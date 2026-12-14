import asyncio
import json
import urllib.parse
import uuid
from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool
from typing import Literal
from src.api.contracts import ApiError, response
from src.api.security import require_account, request_workspace, workspace_owner_key


VIDU_BACKGROUND_GRACE_SECONDS = 300
VIDU_SETUP_SECONDS = 120
VIDU_MAX_SWITCH_IMAGE = 2 * 1024 * 1024 - 512


class TrialStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider_id: Literal["vidu_stream"] = "vidu_stream"
    mode: Literal["auto", "single", "outfit", "experimental"] = "auto"
    draft_revision: int = Field(ge=1, strict=True)
    transfer_approved: bool = False
    fees_approved: bool = False
    experimental_approved: bool = False
    max_session_duration: int = Field(default=60, ge=0, le=300, strict=True)


class TrialToken(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: str = Field(min_length=32, max_length=32)


class TrialStop(BaseModel):
    model_config = ConfigDict(extra="forbid")
    local_disconnected: bool = False


class TrialObservation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["awaiting_frame", "running"]


class GarmentTransfer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    draft_revision: int = Field(ge=1, strict=True)
    transfer_approved: bool = False


def trial_router(context):
    router = APIRouter(prefix="/api/v2/realtime")

    @router.post("/authorize")
    def authorize(payload: TrialStart, request: Request):
        require_account(request)
        ws = request_workspace(request)
        return response(request, ws.realtime.authorize(workspace_owner_key(request), payload.provider_id, payload.mode,
                        payload.draft_revision, payload.transfer_approved, payload.fees_approved,
                        payload.experimental_approved, payload.max_session_duration))

    @router.post("/token")
    def token(payload: TrialToken, request: Request):
        require_account(request)
        ws = request_workspace(request)
        return response(request, ws.realtime.token(workspace_owner_key(request), payload.session_id, str(request.base_url).rstrip("/")))

    @router.get("/recovery")
    def recovery(request: Request):
        return response(request, request_workspace(request).realtime.recovery())

    @router.post("/recovery/{sid}/check")
    def reconcile(sid: str, request: Request):
        require_account(request)
        return response(request, request_workspace(request).realtime.reconcile(sid))

    @router.get("/sessions/{sid}")
    def status(sid: str, request: Request):
        return response(request, request_workspace(request).realtime.get(workspace_owner_key(request), sid))

    @router.post("/sessions/{sid}/observe")
    def observe(sid: str, payload: TrialObservation, request: Request):
        return response(request, request_workspace(request).realtime.observe(workspace_owner_key(request), sid, payload.status))

    @router.post("/sessions/{sid}/stop")
    def stop(sid: str, payload: TrialStop, request: Request):
        session = request_workspace(request).realtime.stop(workspace_owner_key(request), sid, payload.local_disconnected)
        return response(request, {"session": session, "stopped": session["status"] in {"stopped", "not_started"}})

    @router.post("/sessions/{sid}/garment")
    def garment(sid: str, payload: GarmentTransfer, request: Request):
        require_account(request)
        return response(request, request_workspace(request).realtime.permit_garment(
            workspace_owner_key(request), sid, payload.draft_revision, payload.transfer_approved,
            include_image=request.headers.get("X-FitVision-Reference") == "jpeg"))

    @router.websocket("/vidu/ws/{sid}")
    async def vidu_control_ws(websocket: WebSocket, sid: str):
        if len(sid) != 32 or any(ch not in "0123456789abcdef" for ch in sid):
            await websocket.close(code=1008)
            return
        sessions = websocket.app.state.local_sessions
        if sessions.public_origin:
            allowed = sessions.public_site_allowed(websocket, websocket=True)
        else:
            client_host = websocket.client.host if websocket.client else ""
            origin = websocket.headers.get("origin", "")
            allowed = (client_host in {"127.0.0.1", "::1"} and
                       (not origin or urllib.parse.urlsplit(origin).hostname in {"127.0.0.1", "localhost", "::1"}))
        cookie = websocket.cookies.get(sessions.COOKIE, "")
        if not allowed or not sessions.valid(cookie):
            await websocket.close(code=1008)
            return
        if context.vault is not None:
            info = sessions.owner_info(cookie)
            if not info:
                await websocket.close(code=1008)
                return
            ws = await run_in_threadpool(context.workspace_for, info["user_id"])
            owner_key = f"{info['user_id']}:{cookie}"
        else:
            ws = context.default_workspace
            owner_key = cookie
        lease = None
        try:
            target = await run_in_threadpool(ws.realtime.vidu_ws_target, owner_key, sid)
        except ApiError:
            await websocket.close(code=1008)
            return
        if context.public_vidu_controls is not None:
            try:
                lease = context.public_vidu_controls.acquire()
            except ApiError:
                await run_in_threadpool(ws.realtime.unclaim_vidu_control, sid)
                await websocket.close(code=1013)
                return
        first_message = None
        import websockets
        conn_id = uuid.uuid4().hex
        live_id = target["live_id"]
        query = {"live_id": live_id, "conn_id": conn_id}
        if target.get("client_secret"):
            query["client_secret"] = target["client_secret"]
        ws_url = f"wss://{target['host']}/live/ws/live/connect?{urllib.parse.urlencode(query)}"
        seq = 0
        ready = False
        hangup_sent = False
        provider_ended = False
        loop = asyncio.get_running_loop()
        presence_deadline = loop.time() + VIDU_BACKGROUND_GRACE_SECONDS
        hard_deadline = loop.time() + VIDU_SETUP_SECONDS
        visible = True
        deadline = asyncio.timeout_at(min(presence_deadline, hard_deadline))

        async def send_signal(upstream, msg_type: int, payload: dict):
            nonlocal seq
            seq += 1
            await upstream.send(json.dumps({
                "type": msg_type,
                "live_id": live_id,
                "conn_id": conn_id,
                "seq_id": seq,
                "payload": payload,
            }))

        async def send_client(data: dict):
            try:
                await asyncio.wait_for(websocket.send_text(json.dumps(data, ensure_ascii=False)), 2)
                return True
            except Exception:
                return False

        try:
            await websocket.accept()
            first_message = asyncio.create_task(websocket.receive_text())
            ws_kwargs = {
                "additional_headers": {"Authorization": target["authorization"]},
                "open_timeout": 15,
                "max_size": 8 * 1024 * 1024,
            }
            if target["host"] == "api.vidu.cn":
                ws_kwargs["proxy"] = None
            async with websockets.connect(ws_url, **ws_kwargs) as upstream:
                if (not await send_client({"event": "remote_open"}) or
                        not await run_in_threadpool(ws.realtime.vidu_control_is_active, sid)):
                    return
                if first_message.done():
                    raw = first_message.result()
                    try:
                        early = json.loads(raw)
                    except ValueError:
                        early = None
                    if isinstance(early, dict) and early.get("action") == "hangup":
                        return
                await asyncio.wait_for(send_signal(upstream, 1, {"conn_init": {"version": 1}}), 3)

                async def retry_init_if_not_ready():
                    for _ in range(25):
                        await asyncio.sleep(2.0)
                        if ready or hangup_sent:
                            return
                        try:
                            await send_signal(upstream, 1, {"conn_init": {"version": 1}})
                        except Exception:
                            return

                retry_task = None

                async def upstream_to_client():
                    nonlocal ready, retry_task, hard_deadline, provider_ended
                    import logging
                    vidu_log = logging.getLogger("fitvision.vidu_ws")
                    async for raw in upstream:
                        try:
                            message = json.loads(raw if isinstance(raw, str) else raw.decode("utf-8"))
                        except Exception:
                            continue
                        if not isinstance(message, dict):
                            continue
                        msg_type = message.get("type")
                        payload = message.get("payload") or {}
                        if not isinstance(payload, dict):
                            continue
                        if msg_type == 2 and isinstance(payload.get("conn_init_ack"), dict):
                            ack = payload["conn_init_ack"]
                            if ack.get("success") is True:
                                if not ready:
                                    duration = target["max_session_duration"]
                                    hard_deadline = loop.time() + duration if duration else float("inf")
                                    deadline.reschedule(min(hard_deadline, presence_deadline))
                                ready = True
                                if retry_task and not retry_task.done():
                                    retry_task.cancel()
                                vidu_log.info("Vidu WS conn_init_ack ok live_id=%s", live_id)
                                await send_client({"event": "on_live", "live_id": live_id})
                            elif ack.get("error_code") == "NOT_READY":
                                vidu_log.info("Vidu WS NOT_READY live_id=%s; waiting/retrying", live_id)
                                await send_client({"event": "not_ready"})
                                if retry_task is None or retry_task.done():
                                    retry_task = asyncio.create_task(retry_init_if_not_ready())
                            else:
                                reason = ack.get("error_msg") or ack.get("error_code") or "Vidu 控制通道初始化失败"
                                vidu_log.warning("Vidu WS conn_init_ack failed: %s", reason)
                                await send_client({"event": "fatal", "message": str(reason)})
                                return
                        elif msg_type == 6:
                            provider_ended = True
                            reason = (payload.get("hangup") or {}).get("hangup_reason") or "unknown"
                            vidu_log.info("Vidu WS server_hangup live_id=%s reason=%s", live_id, reason)
                            await send_client({"event": "server_hangup", "reason": str(reason)})
                            return
                        else:
                            await send_client({"event": "vidu_message", "message": message})

                async def client_to_upstream():
                    nonlocal hangup_sent, presence_deadline, visible, first_message
                    last_switch_at = float("-inf")
                    while True:
                        if first_message is not None:
                            pending_message, first_message = first_message, None
                            raw = await pending_message
                        else:
                            raw = await websocket.receive_text()
                        try:
                            msg = json.loads(raw)
                        except Exception:
                            continue
                        action = msg.get("action") if isinstance(msg, dict) else None
                        if context.vault is not None and action != "hangup":
                            current = sessions.owner_info(cookie)
                            if current is None or current["user_id"] != info["user_id"]:
                                return
                        if action == "presence":
                            reported = msg.get("visible")
                            if isinstance(reported, bool) and (reported or visible):
                                presence_deadline = loop.time() + VIDU_BACKGROUND_GRACE_SECONDS
                                deadline.reschedule(min(hard_deadline, presence_deadline))
                                visible = reported
                            continue
                        if action == "hangup":
                            if not hangup_sent:
                                await asyncio.wait_for(send_signal(upstream, 5, {"hangup": {"hangup_reason": "user_end"}}), 3)
                                hangup_sent = True
                            return
                        if action == "switch_prompt":
                            if not ready:
                                await send_client({"event": "action_error", "message": "Vidu 渲染器正在预热，请稍后再换装"})
                                continue
                            image_url = msg.get("image_url")
                            if sessions.public_origin:
                                now = loop.time()
                                if now - last_switch_at < 0.75:
                                    await send_client({"event": "action_error", "message": "请稍等片刻后再换件"})
                                    continue
                                if (not isinstance(image_url, str) or len(image_url) > VIDU_MAX_SWITCH_IMAGE
                                        or not image_url.startswith("data:image/jpeg;base64,")):
                                    await send_client({"event": "action_error", "message": "换件需要使用合规大小的服装图片"})
                                    continue
                                last_switch_at = now
                            editing_type = msg.get("editing_type") or "virtual_tryon"
                            if editing_type not in {"virtual_tryon", "style_transfer", "subject_replacement", "background_replacement"}:
                                await send_client({"event": "action_error", "message": "不支持的编辑模式"})
                                continue
                            prompt_body = {"editing_type": editing_type}
                            if isinstance(image_url, str) and image_url:
                                if not (image_url.startswith("data:image/") or image_url.startswith("https://") or image_url.startswith("ssupload:?id=")):
                                    await send_client({"event": "action_error", "message": "服装参考图格式无效"})
                                    continue
                                prompt_body["prompts"] = [{"type": "image", "content": image_url}]
                            # A stop from another tab may precede the periodic watcher.
                            if not await run_in_threadpool(ws.realtime.vidu_control_is_active, sid):
                                return
                            await send_signal(upstream, 13, {"switch_prompt": prompt_body})
                            await send_client({"event": "switch_prompt_sent"})

                async def watch_stop():
                    while True:
                        await asyncio.sleep(2)
                        if not await run_in_threadpool(ws.realtime.vidu_control_is_active, sid):
                            return
                        if context.vault is not None:
                            current = sessions.owner_info(cookie)
                            if current is None or current["user_id"] != info["user_id"]:
                                return

                tasks = [asyncio.create_task(relay()) for relay in (upstream_to_client, client_to_upstream, watch_stop)]
                stop_reason = None
                try:
                    async with deadline:
                        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                except TimeoutError:
                    if hard_deadline <= presence_deadline:
                        stop_reason = "已达本次试衣时长" if ready else "等待 Vidu 准备超时"
                    else:
                        stop_reason = "页面离开前台已超过 5 分钟"
                finally:
                    if retry_task:
                        tasks.append(retry_task)
                    for task in tasks:
                        if not task.done():
                            task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    if not hangup_sent and not provider_ended:
                        try:
                            await asyncio.wait_for(send_signal(upstream, 5, {"hangup": {"hangup_reason": "user_end"}}), 3)
                        except Exception:
                            pass
                    if stop_reason:
                        await send_client({"event": "server_stop", "reason": stop_reason})
        except WebSocketDisconnect:
            pass
        except Exception as exc:
            import logging
            logging.getLogger("fitvision.vidu_ws").warning("Vidu WS proxy closed: %s", type(exc).__name__)
            await send_client({"event": "fatal", "message": f"Vidu 控制连接失败（{type(exc).__name__}），请检查密钥、余额或直连网络"})
        finally:
            if first_message is not None:
                first_message.cancel()
                await asyncio.gather(first_message, return_exceptions=True)
            try:
                await run_in_threadpool(ws.realtime.release_vidu_handle, sid)
            finally:
                if lease is not None:
                    lease.release()
            try:
                await websocket.close()
            except Exception:
                pass

    return router
