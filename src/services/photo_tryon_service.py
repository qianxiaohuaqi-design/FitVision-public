"""HD Static Photo Try-On service supporting Aliyun Bailian OutfitAnyone (aitryon) & Kuaishou Kling (kolors-virtual-try-on)."""
from contextlib import closing
import base64
import hashlib
import hmac
import io
import json
import os
import re
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import quote, urlsplit
import httpx
from PIL import Image
from src.api.contracts import ApiError
from src.services.image_assets import checked_image
from src.services.wardrobe_models import category, piece_ids


DASHSCOPE_BASE = "https://dashscope.aliyuncs.com"
KLING_BASE = "https://api-beijing.klingai.com"
PROVIDERS = {"dashscope_aitryon", "kling_tryon", "custom_image_tryon"}
DEFAULT_DASHSCOPE_MODEL = "qwen-image-3.0-pro"
DEFAULT_KLING_MODEL = "kling-image-o1"
_MODEL_RE = re.compile(r"^[A-Za-z0-9._:/-]{2,80}$")


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def build_kling_jwt(access_key: str, secret_key: str, *, ttl: int = 1800) -> str:
    """Sign Kling AI HS256 JWT using Python stdlib only."""
    now = int(time.time())
    header = _b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8"))
    payload = _b64url(json.dumps({"iss": access_key, "exp": now + ttl, "nbf": now - 5}, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{header}.{payload}".encode("ascii")
    sig = _b64url(hmac.new(secret_key.encode("utf-8"), signing_input, hashlib.sha256).digest())
    return f"{header}.{payload}.{sig}"


def resolve_kling_bearer(api_key: str = "", access_key: str = "", secret_key: str = "") -> str:
    """Support both Kling 2026 single API Key (direct Bearer) and legacy AccessKey+SecretKey JWT."""
    key = (api_key or "").strip()
    if key:
        return key
    ak = (access_key or "").strip()
    sk = (secret_key or "").strip()
    if ak and sk:
        return build_kling_jwt(ak, sk)
    if ak:
        return ak
    return ""


def _prepare_jpeg(raw: bytes, *, max_side: int = 1536, quality: int = 92) -> bytes:
    with Image.open(io.BytesIO(raw)) as src:
        rgb = Image.new("RGB", src.size, (255, 255, 255))
        rgba = src.convert("RGBA")
        rgb.paste(rgba, mask=rgba.split()[3])
        rgb.thumbnail((max_side, max_side))
        out = io.BytesIO()
        rgb.save(out, format="JPEG", quality=quality)
        return out.getvalue()


class PhotoTryOnService:
    def __init__(self, root: Path, catalog, settings, external_enabled: bool = False, http_client_factory=None):
        self.root = root
        self.catalog = catalog
        self.settings = settings
        self.external_enabled = external_enabled
        self._default_http_factory = lambda timeout=20.0: httpx.Client(timeout=timeout, follow_redirects=False, trust_env=False)
        self._http_client_factory = http_client_factory or self._default_http_factory
        self.db_path = root / "photo_tryon_jobs.sqlite3"
        self.assets_dir = root / "photo_tryon_results"
        self.lock = threading.RLock()
        self._submitting = threading.Lock()
        self._background = set()
        self._init_db()

    def _init_db(self):
        self.root.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.db_path, timeout=5)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS photo_jobs (
                id TEXT PRIMARY KEY,
                provider TEXT NOT NULL,
                model TEXT NOT NULL,
                status TEXT NOT NULL,
                upstream_task_id TEXT,
                garments_json TEXT NOT NULL,
                error_message TEXT,
                person_file TEXT,
                result_file TEXT,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            )""")

    def _connect(self):
        return sqlite3.connect(self.db_path, timeout=5)

    def _row_to_dict(self, row) -> dict:
        job_id = row[0]
        return {
            "id": job_id,
            "provider": row[1],
            "model": row[2],
            "status": row[3],
            "upstream_task_id": row[4],
            "garments": json.loads(row[5] or "[]"),
            "error": row[6] or "",
            "has_person": bool(row[7] and (self.assets_dir / row[7]).exists()),
            "has_result": bool(row[8] and (self.assets_dir / row[8]).exists()),
            "person_url": f"/api/v2/photo-tryon/jobs/{job_id}/person" if row[7] else None,
            "result_url": f"/api/v2/photo-tryon/jobs/{job_id}/result" if row[8] else None,
            "created_at": row[9],
            "updated_at": row[10],
        }

    def list_jobs(self, limit: int = 20) -> list[dict]:
        with closing(self._connect()) as db:
            rows = db.execute(
                """SELECT id, provider, model, status, upstream_task_id, garments_json, error_message,
                          person_file, result_file, created_at, updated_at
                   FROM photo_jobs ORDER BY created_at DESC LIMIT ?""",
                (max(1, min(limit, 50)),),
            ).fetchall()
        return [self._row_to_dict(r) for r in rows]

    def get_job_record(self, job_id: str) -> dict:
        if not isinstance(job_id, str) or len(job_id) != 32:
            raise ApiError(404, "PHOTO_JOB_NOT_FOUND", "高清试穿记录不存在")
        with closing(self._connect()) as db:
            row = db.execute(
                """SELECT id, provider, model, status, upstream_task_id, garments_json, error_message,
                          person_file, result_file, created_at, updated_at
                   FROM photo_jobs WHERE id=?""",
                (job_id,),
            ).fetchone()
        if not row:
            raise ApiError(404, "PHOTO_JOB_NOT_FOUND", "高清试穿记录不存在")
        return self._row_to_dict(row)

    def _secret(self, name: str) -> str:
        return self.settings.secret_value(name)

    def _resolve_garments(self, provider: str, draft_revision: int):
        state = self.catalog.snapshot()
        draft = state["meta"]["draft"]
        if draft["revision"] != draft_revision:
            raise ApiError(409, "DRAFT_CHANGED", "搭配已变化，请重新确认后再提交高清试穿")
        slots = draft["slots"]
        ids = piece_ids(slots)
        if not ids:
            raise ApiError(422, "GARMENT_REQUIRED", "请先在衣橱中选择至少一件服装")
        items = []
        for item_id in ids:
            item = self.catalog._item(state, item_id)
            cat = category(item.get("category"))
            if cat == "legacy":
                raise ApiError(422, "INVALID_CATEGORY", "旧分类不支持高清试穿，请更换服装")
            items.append({"id": item_id, "name": str(item.get("name", ""))[:120], "category": cat})

        if provider in {"dashscope_aitryon", "kling_tryon"}:
            top_id = slots.get("dress") or slots.get("outerwear") or slots.get("top")
            bottom_id = None if slots.get("dress") else slots.get("bottom")
            if not top_id and not bottom_id:
                top_id = ids[0]
            top_bytes = _prepare_jpeg(self.catalog.image_bytes(top_id)) if top_id else None
            bottom_bytes = _prepare_jpeg(self.catalog.image_bytes(bottom_id)) if bottom_id else None
            return items, {"top": top_bytes, "bottom": bottom_bytes}

        # Custom generic image API receives a single garment/outfit reference image
        if len(ids) == 1:
            cloth_raw = self.catalog.image_bytes(ids[0])
        elif slots.get("top") and slots.get("bottom") and len(ids) == 2:
            cloth_raw = self.catalog.compose_outfit_preview()
        else:
            from src.services.trial_reference import experimental_preview
            cloth_raw = experimental_preview(self.catalog, draft_revision)
        return items, {"cloth": _prepare_jpeg(cloth_raw)}

    def _dashscope_upload_temp(self, client: httpx.Client, api_key: str, model: str, image_bytes: bytes, filename: str) -> str:
        policy_res = client.get(
            f"{DASHSCOPE_BASE}/api/v1/uploads",
            params={"action": "getPolicy", "model": model},
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        )
        if policy_res.status_code != 200:
            raise ApiError(502, "DASHSCOPE_UPLOAD_POLICY_FAILED", f"阿里云百炼上传凭证获取失败（HTTP {policy_res.status_code}）")
        data = (policy_res.json() or {}).get("data") or {}
        upload_host = data.get("upload_host")
        upload_dir = data.get("upload_dir")
        if not upload_host or not upload_dir or not data.get("oss_access_key_id") or not data.get("policy") or not data.get("signature"):
            raise ApiError(502, "DASHSCOPE_UPLOAD_POLICY_INVALID", "阿里云百炼上传凭证结构异常")
        key = f"{upload_dir.rstrip('/')}/{filename}"
        form = {
            "OSSAccessKeyId": str(data["oss_access_key_id"]),
            "Signature": str(data["signature"]),
            "policy": str(data["policy"]),
            "x-oss-object-acl": str(data.get("x_oss_object_acl", "private")),
            "x-oss-forbid-overwrite": str(data.get("x_oss_forbid_overwrite", "true")),
            "key": key,
            "success_action_status": "200",
        }
        up_res = client.post(upload_host, data=form, files={"file": (filename, image_bytes, "image/jpeg")})
        if up_res.status_code not in {200, 204}:
            raise ApiError(502, "DASHSCOPE_OSS_UPLOAD_FAILED", f"阿里云百炼临时素材上传失败（HTTP {up_res.status_code}）")
        return f"oss://{key}"

    def _save_result_bytes(self, job_id: str, raw: bytes, content_type: str | None = None) -> str:
        ext = ".png"
        ctype = (content_type or "").split(";")[0].strip().lower()
        if ctype == "image/jpeg":
            ext = ".jpg"
        elif ctype == "image/webp":
            ext = ".webp"
        normalized = checked_image(raw, f"result{ext}", ctype or None)
        filename = f"{job_id}-result.png"
        self.assets_dir.mkdir(parents=True, exist_ok=True)
        (self.assets_dir / filename).write_bytes(normalized)
        return filename

    def _extract_image_from_chat_payload(self, body: dict) -> tuple[bytes | None, str | None, str]:
        """Extract generated image bytes or HTTPS URL from OpenAI-compatible multimodal chat responses."""
        choices = body.get("choices") or []
        message = (choices[0].get("message") if choices and isinstance(choices[0], dict) else None) or {}
        candidates: list[str] = []
        # 1. OpenRouter / Gemini OpenAI-compat: message.images = [{image_url: {url: "data:image/..."}}]
        for item in message.get("images") or []:
            if isinstance(item, dict):
                if isinstance(item.get("b64_json"), str):
                    return base64.b64decode(item["b64_json"]), "image/png", ""
                url = (item.get("image_url") or {}).get("url") if isinstance(item.get("image_url"), dict) else item.get("url")
                if isinstance(url, str):
                    candidates.append(url)
        # 2. Structured content parts
        content = message.get("content")
        if isinstance(content, list):
            for part in content:
                if not isinstance(part, dict):
                    continue
                if isinstance(part.get("b64_json"), str):
                    return base64.b64decode(part["b64_json"]), "image/png", ""
                img_obj = part.get("image_url")
                if isinstance(img_obj, dict) and isinstance(img_obj.get("url"), str):
                    candidates.append(img_obj["url"])
                elif isinstance(part.get("text"), str):
                    candidates.append(part["text"])
        elif isinstance(content, str):
            candidates.append(content)

        for text in candidates:
            m_data = re.search(r"data:(image/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)", text)
            if m_data:
                ctype = m_data.group(1)
                b64 = re.sub(r"\s+", "", m_data.group(2))
                return base64.b64decode(b64), ctype, ""
            m_url = re.search(r"https://[^\s)\"'>]+", text)
            if m_url:
                return None, None, m_url.group(0)
        return None, None, ""

    def _run_custom_image_tryon(
        self,
        *,
        job_id: str,
        person_jpg: bytes,
        cloth_jpg: bytes,
        garments: list[dict],
        api_key: str,
        api_base: str,
        model: str,
        protocol: str,
    ) -> str:
        parsed = urlsplit(api_base)
        if parsed.scheme not in {"https", "http"} or not parsed.hostname or parsed.username or parsed.password:
            raise ApiError(422, "INVALID_IMAGE_ENDPOINT", "自定义生图服务地址无效")
        names = "、".join(g["name"] for g in garments if g.get("name")) or "参考服装"
        prompt = (
            f"Virtual fashion try-on: dress the person from the first photo in the garment(s) shown in the second reference image ({names}). "
            "Preserve the person's identity, face, hair, body proportions, pose, hands, and original background accurately. "
            "Render realistic fabric drape, texture, lighting, and shadows."
        )
        base = api_base.rstrip("/")
        # Allow system proxy for user-configured external endpoints while keeping custom http_client_factory injectable in tests
        client_cm = (
            httpx.Client(timeout=90.0, follow_redirects=False, trust_env=True)
            if self._http_client_factory is self._default_http_factory
            else self._http_client_factory(timeout=90.0)
        )
        with client_cm as client:
            if protocol == "openai_chat_image":
                endpoint = base if base.endswith("/chat/completions") else f"{base}/chat/completions"
                p_uri = "data:image/jpeg;base64," + base64.b64encode(person_jpg).decode("ascii")
                g_uri = "data:image/jpeg;base64," + base64.b64encode(cloth_jpg).decode("ascii")
                resp = client.post(
                    endpoint,
                    headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                    json={
                        "model": model,
                        "modalities": ["image", "text"],
                        "messages": [{
                            "role": "user",
                            "content": [
                                {"type": "text", "text": prompt},
                                {"type": "image_url", "image_url": {"url": p_uri}},
                                {"type": "image_url", "image_url": {"url": g_uri}},
                            ],
                        }],
                    },
                )
                if resp.status_code != 200:
                    raise ApiError(502, "CUSTOM_IMAGE_FAILED", f"自定义生图接口调用失败（HTTP {resp.status_code}），请检查模型与密钥")
                body = resp.json() or {}
                raw_img, ctype, img_url = self._extract_image_from_chat_payload(body)
                if raw_img:
                    return self._save_result_bytes(job_id, raw_img, ctype)
                if img_url:
                    return self._download_result(client, job_id, img_url)
                raise ApiError(502, "CUSTOM_IMAGE_EMPTY", "该模型未返回图像数据，请确认所选模型支持生图输出")

            # Default: OpenAI Images Edits compatible protocol (/images/edits)
            endpoint = base if base.endswith("/images/edits") else f"{base}/images/edits"
            resp = client.post(
                endpoint,
                headers={"Authorization": f"Bearer {api_key}"},
                data={"model": model, "prompt": prompt},
                files=[
                    ("image[]", ("person.jpg", person_jpg, "image/jpeg")),
                    ("image[]", ("garment.jpg", cloth_jpg, "image/jpeg")),
                ],
            )
            if resp.status_code != 200:
                raise ApiError(502, "CUSTOM_IMAGE_FAILED", f"自定义生图接口调用失败（HTTP {resp.status_code}），请检查接口地址与模型名")
            body = resp.json() or {}
            data_list = body.get("data") if isinstance(body.get("data"), list) else []
            first = data_list[0] if data_list and isinstance(data_list[0], dict) else {}
            if isinstance(first.get("b64_json"), str) and first["b64_json"]:
                return self._save_result_bytes(job_id, base64.b64decode(first["b64_json"]), "image/png")
            if isinstance(first.get("url"), str) and first["url"]:
                return self._download_result(client, job_id, first["url"])
            raise ApiError(502, "CUSTOM_IMAGE_EMPTY", "生图服务未返回图片数据或有效链接")

    def _check_revision(self, revision):
        if revision is not None and revision != self.settings.get()["revision"]:
            raise ApiError(409, "MODEL_SETTINGS_CHANGED", "服务设置已变更，请刷新并重新核对")

    def submit_job(self, **fields):
        if not self._submitting.acquire(blocking=False):
            raise ApiError(409, "PHOTO_IN_PROGRESS", "本账号已在提交高清试穿，请勿重复提交")
        try:
            with self.lock, closing(self._connect()) as db:
                if self._background or db.execute("SELECT 1 FROM photo_jobs WHERE status='running' LIMIT 1").fetchone():
                    raise ApiError(409, "PHOTO_IN_PROGRESS", "请先核对尚未结束的高清试穿任务")
            return self._submit_job(**fields)
        finally:
            self._submitting.release()

    def _finish_job(self, job_id, status, err_msg, result_file):
        with self.lock, closing(self._connect()) as db, db:
            changed = db.execute(
                "UPDATE photo_jobs SET status=?, error_message=?, result_file=?, updated_at=? WHERE id=?",
                (status, err_msg, result_file, time.time(), job_id))
            if not changed.rowcount:
                (self.assets_dir / f"{job_id}-result.png").unlink(missing_ok=True)

    def _submit_job(
        self,
        *,
        provider: str,
        model: str | None,
        person_raw: bytes,
        person_filename: str,
        person_content_type: str | None,
        draft_revision: int,
        transfer_approved: bool,
        fees_approved: bool,
        expected_revision: str | None = None,
    ) -> dict:
        if not self.external_enabled:
            raise ApiError(403, "EXTERNAL_TRIAL_DISABLED", "外部能力当前已关闭，未向云端发送照片")
        if transfer_approved is not True or fees_approved is not True:
            raise ApiError(403, "TRIAL_CONSENT_REQUIRED", "提交高清试穿前需明确确认照片外发与费用")
        if provider not in PROVIDERS:
            raise ApiError(422, "INVALID_PHOTO_PROVIDER", "不支持的高清试穿服务商")

        with self.settings.lock:
            self._check_revision(expected_revision)
            api_key = ""
            kling_bearer = ""
            dashscope_base = DASHSCOPE_BASE
            custom_base = custom_proto = ""
            if provider == "dashscope_aitryon":
                candidate = (model or self._secret("DASHSCOPE_MODEL") or DEFAULT_DASHSCOPE_MODEL).strip()
                resolved_model = candidate if _MODEL_RE.match(candidate) else DEFAULT_DASHSCOPE_MODEL
                dashscope_base = (self._secret("DASHSCOPE_API_BASE") or DASHSCOPE_BASE).strip().rstrip("/")
                if not dashscope_base.startswith(("https://", "http://")):
                    dashscope_base = DASHSCOPE_BASE
                api_key = self._secret("DASHSCOPE_API_KEY")
                if not api_key:
                    raise ApiError(409, "PROVIDER_NOT_CONFIGURED", "请先在设置页保存阿里云百炼 API Key（DASHSCOPE_API_KEY）")
            elif provider == "kling_tryon":
                candidate = (model or self._secret("KLING_MODEL") or DEFAULT_KLING_MODEL).strip()
                resolved_model = candidate if _MODEL_RE.match(candidate) else DEFAULT_KLING_MODEL
                kling_bearer = resolve_kling_bearer(
                    self._secret("KLING_API_KEY"),
                    self._secret("KLING_ACCESS_KEY"),
                    self._secret("KLING_SECRET_KEY"),
                )
                if not kling_bearer:
                    raise ApiError(409, "PROVIDER_NOT_CONFIGURED", "请先在设置页保存快手可灵 API Key")
            else:
                api_key = self._secret("CUSTOM_IMAGE_API_KEY")
                custom_base = self._secret("CUSTOM_IMAGE_API_BASE")
                resolved_model = (model or self._secret("CUSTOM_IMAGE_MODEL")).strip()
                custom_proto = self._secret("CUSTOM_IMAGE_PROTOCOL") or "openai_images"
                if not api_key or not custom_base or not resolved_model:
                    raise ApiError(409, "PROVIDER_NOT_CONFIGURED", "请先在设置页填写通用生图 API 的地址、模型名称与 API Key")

        # Validate & normalize uploaded person photo locally first
        person_png = checked_image(person_raw, person_filename or "person.png", person_content_type)
        person_jpg = _prepare_jpeg(person_png)
        garments, media = self._resolve_garments(provider, draft_revision)

        if self.settings.vault is not None:
            try:
                self.settings.vault.record(f"photo_tryon_{provider}")
            except sqlite3.Error:
                raise ApiError(503, "ACTIVITY_WRITE_FAILED", "本机活动记录写入失败，未发起外部请求") from None

        job_id = uuid.uuid4().hex
        self.assets_dir.mkdir(parents=True, exist_ok=True)
        person_file = f"{job_id}-person.png"
        (self.assets_dir / person_file).write_bytes(person_png)

        if provider == "custom_image_tryon":
            try:
                result_file = self._run_custom_image_tryon(
                    job_id=job_id,
                    person_jpg=person_jpg,
                    cloth_jpg=media["cloth"],
                    garments=garments,
                    api_key=api_key,
                    api_base=custom_base,
                    model=resolved_model,
                    protocol=custom_proto,
                )
            except ApiError:
                (self.assets_dir / person_file).unlink(missing_ok=True)
                raise
            except Exception:
                (self.assets_dir / person_file).unlink(missing_ok=True)
                raise ApiError(503, "PHOTO_TRYON_NETWORK_ERROR", "连接自定义生图服务失败，请检查网络或配置") from None
            now = time.time()
            with closing(self._connect()) as db, db:
                db.execute(
                    """INSERT INTO photo_jobs
                       (id, provider, model, status, upstream_task_id, garments_json, error_message, person_file, result_file, created_at, updated_at)
                       VALUES (?, ?, ?, 'succeeded', '', ?, '', ?, ?, ?, ?)""",
                    (job_id, provider, resolved_model, json.dumps(garments, ensure_ascii=False), person_file, result_file, now, now),
                )
            return self.get_job_record(job_id)

        garment_desc = "、".join(g["name"] for g in garments if g.get("name")) or "所选服装"
        if provider == "dashscope_aitryon":
            content_parts = [{"image": f"data:image/jpeg;base64,{base64.b64encode(person_jpg).decode('ascii')}"}]
            garment_refs = []
            if media["top"]:
                content_parts.append({"image": f"data:image/jpeg;base64,{base64.b64encode(media['top']).decode('ascii')}"})
                garment_refs.append(f"图{len(content_parts)}")
            if media["bottom"]:
                content_parts.append({"image": f"data:image/jpeg;base64,{base64.b64encode(media['bottom']).decode('ascii')}"})
                garment_refs.append(f"图{len(content_parts)}")
            ref_label = "与".join(garment_refs) or "图2"
            content_parts.append({
                "text": (
                    f"虚拟试穿换装：严格保留图1中人物的五官、发型、眼镜、表情、身形、姿势以及背景环境不变，"
                    f"将图1人物身上的服装自然替换为{ref_label}中的目标服装（{garment_desc}）。"
                    f"准确还原服装原本的颜色、图案、剪裁版型、面料纹理与真实光影垂坠感，输出高清写实照片。"
                )
            })
            now = time.time()
            with closing(self._connect()) as db, db:
                db.execute(
                    """INSERT INTO photo_jobs
                       (id, provider, model, status, upstream_task_id, garments_json, error_message, person_file, result_file, created_at, updated_at)
                       VALUES (?, ?, ?, 'running', '', ?, '', ?, '', ?, ?)""",
                    (job_id, provider, resolved_model, json.dumps(garments, ensure_ascii=False), person_file, now, now),
                )

            def _run_dashscope_bg():
                err_msg = ""
                result_file = ""
                status = "failed"
                try:
                    with self._http_client_factory(timeout=120.0) as client:
                        resp = client.post(
                            f"{dashscope_base}/api/v1/services/aigc/multimodal-generation/generation",
                            headers={
                                "Authorization": f"Bearer {api_key}",
                                "Content-Type": "application/json",
                            },
                            json={
                                "model": resolved_model,
                                "input": {"messages": [{"role": "user", "content": content_parts}]},
                                "parameters": {"n": 1, "watermark": False},
                            },
                        )
                        if resp.status_code != 200:
                            msg = ""
                            try:
                                j = resp.json() or {}
                                code = str(j.get("code") or "")
                                detail = str(j.get("message") or "")
                                msg = f"{code}: {detail}".strip(": ")[:220]
                            except Exception:
                                msg = (resp.text or "")[:160]
                            err_msg = f"通义试衣任务失败（HTTP {resp.status_code}）{('：' + msg) if msg else ''}"
                        else:
                            body = resp.json() or {}
                            output = body.get("output") or {}
                            choices = output.get("choices") or []
                            msg_content = ((choices[0].get("message") if choices and isinstance(choices[0], dict) else None) or {}).get("content") or []
                            result_url = ""
                            if isinstance(msg_content, list):
                                for part in msg_content:
                                    if isinstance(part, dict) and isinstance(part.get("image"), str) and part["image"]:
                                        result_url = part["image"]
                                        break
                            if not result_url:
                                result_url = str(output.get("image_url") or ((output.get("results") or [{}])[0].get("url") if isinstance(output.get("results"), list) and output.get("results") else "") or "")
                            if not result_url:
                                err_msg = "通义图像编辑已完成但未返回图片地址"
                            else:
                                result_file = self._download_result(client, job_id, result_url)
                                status = "succeeded"
                except ApiError as exc:
                    err_msg = exc.message
                except httpx.TimeoutException:
                    err_msg = "连接阿里云百炼生图超时（120秒），请检查网络或尝试更快的模型（如 qwen-image-2.1-turbo）"
                except Exception as exc:
                    err_msg = f"连接阿里云百炼服务失败（{type(exc).__name__}），请检查网络或配置"
                try:
                    self._finish_job(job_id, status, err_msg, result_file)
                finally:
                    with self.lock:
                        self._background.discard(job_id)

            with self.lock:
                self._background.add(job_id)
                try:
                    threading.Thread(target=_run_dashscope_bg, name=f"dashscope-{job_id[:8]}", daemon=True).start()
                except Exception:
                    self._background.discard(job_id)
                    self._finish_job(job_id, "failed", "未启动任务", "")
                    raise ApiError(503, "PHOTO_THREAD", "本地资源不足，未启动任务") from None
            return self.get_job_record(job_id)

        try:
            with self._http_client_factory(timeout=30.0) as client:
                image_list = [{"image": base64.b64encode(person_jpg).decode("ascii")}]
                kling_refs = []
                if media["top"]:
                    image_list.append({"image": base64.b64encode(media["top"]).decode("ascii")})
                    kling_refs.append(f"<<<image_{len(image_list)}>>>")
                if media["bottom"]:
                    image_list.append({"image": base64.b64encode(media["bottom"]).decode("ascii")})
                    kling_refs.append(f"<<<image_{len(image_list)}>>>")
                kling_ref_text = "与".join(kling_refs) or "<<<image_2>>>"
                resp = client.post(
                    f"{KLING_BASE}/v1/images/omni-image",
                    headers={"Authorization": f"Bearer {kling_bearer}", "Content-Type": "application/json"},
                    json={
                        "model_name": resolved_model,
                        "prompt": (
                            f"虚拟试穿换装：严格保持 <<<image_1>>> 中人物的五官、发型、表情、身形、姿势和背景环境不变，"
                            f"将人物身上的服装自然替换为 {kling_ref_text} 中的目标服装（{garment_desc}），"
                            f"完整保留服装原有颜色、剪裁版型、面料纹理与真实光影垂坠感，写实照片质感。"
                        ),
                        "image_list": image_list,
                        "resolution": "1k",
                        "aspect_ratio": "auto",
                        "n": 1,
                    },
                )
                if resp.status_code != 200:
                    msg = ""
                    try:
                        msg = str((resp.json() or {}).get("message") or "")[:140]
                    except Exception:
                        pass
                    raise ApiError(502, "KLING_SUBMIT_FAILED", f"可灵试衣任务提交失败（HTTP {resp.status_code}）{('：' + msg) if msg else ''}")
                body = resp.json() or {}
                if body.get("code") not in {0, None}:
                    raise ApiError(502, "KLING_SUBMIT_FAILED", f"可灵试衣返回异常：{str(body.get('message') or body.get('code'))[:140]}")
                task_id = str((body.get("data") or {}).get("task_id") or "")
                if not task_id:
                    raise ApiError(502, "KLING_SUBMIT_FAILED", "可灵试衣未返回有效 task_id")
        except ApiError:
            (self.assets_dir / person_file).unlink(missing_ok=True)
            raise
        except Exception:
            (self.assets_dir / person_file).unlink(missing_ok=True)
            raise ApiError(503, "PHOTO_TRYON_NETWORK_ERROR", "连接高清试穿服务商失败，请检查网络或服务配置") from None

        now = time.time()
        with closing(self._connect()) as db, db:
            db.execute(
                """INSERT INTO photo_jobs
                   (id, provider, model, status, upstream_task_id, garments_json, error_message, person_file, result_file, created_at, updated_at)
                   VALUES (?, ?, ?, 'running', ?, ?, '', ?, '', ?, ?)""",
                (job_id, provider, resolved_model, task_id, json.dumps(garments, ensure_ascii=False), person_file, now, now),
            )
        return self.get_job_record(job_id)

    def _download_result(self, client: httpx.Client, job_id: str, url: str) -> str:
        if not isinstance(url, str) or not url.startswith("https://"):
            raise ApiError(502, "INVALID_RESULT_URL", "服务商返回的结果地址无效")
        res = client.get(url)
        if res.status_code != 200 or not res.content:
            raise ApiError(502, "RESULT_DOWNLOAD_FAILED", f"高清试穿结果图下载失败（HTTP {res.status_code}）")
        # Normalize result PNG locally so browser renders purely same-origin verified image
        ext = ".png"
        ctype = (res.headers.get("content-type") or "").split(";")[0].strip().lower()
        if ctype == "image/jpeg":
            ext = ".jpg"
        elif ctype == "image/webp":
            ext = ".webp"
        normalized = checked_image(res.content, f"result{ext}", ctype or None)
        filename = f"{job_id}-result.png"
        self.assets_dir.mkdir(parents=True, exist_ok=True)
        (self.assets_dir / filename).write_bytes(normalized)
        return filename

    def poll_job(self, job_id: str, expected_revision=None) -> dict:
        job = self.get_job_record(job_id)
        if job["status"] in {"succeeded", "failed"}:
            return job
        if not self.external_enabled:
            return job
        provider = job["provider"]
        task_id = job["upstream_task_id"]
        if not task_id:
            return job

        with self.settings.lock:
            self._check_revision(expected_revision)
            api_key = self._secret("DASHSCOPE_API_KEY") if provider == "dashscope_aitryon" else ""
            kling_bearer = resolve_kling_bearer(
                self._secret("KLING_API_KEY"), self._secret("KLING_ACCESS_KEY"), self._secret("KLING_SECRET_KEY")
            ) if provider == "kling_tryon" else ""
        remote_status = "running"
        result_url = ""
        err_msg = ""
        try:
            with self._http_client_factory(timeout=15.0) as client:
                if provider == "dashscope_aitryon":
                    if not api_key:
                        raise ApiError(409, "PROVIDER_NOT_CONFIGURED", "未配置阿里云百炼 API Key")
                    resp = client.get(
                        f"{DASHSCOPE_BASE}/api/v1/tasks/{quote(task_id, safe='')}",
                        headers={"Authorization": f"Bearer {api_key}"},
                    )
                    if resp.status_code != 200:
                        raise ApiError(502, "DASHSCOPE_POLL_FAILED", f"查询通义任务状态失败（HTTP {resp.status_code}）")
                    output = (resp.json() or {}).get("output") or {}
                    t_status = str(output.get("task_status") or "").upper()
                    if t_status == "SUCCEEDED":
                        remote_status = "succeeded"
                        result_url = str(output.get("image_url") or ((output.get("results") or [{}])[0].get("url") if isinstance(output.get("results"), list) and output.get("results") else "") or "")
                    elif t_status in {"FAILED", "CANCELED", "UNKNOWN"}:
                        remote_status = "failed"
                        err_msg = str(output.get("message") or output.get("code") or "通义试衣生成失败")[:200]
                else:
                    if not kling_bearer:
                        raise ApiError(409, "PROVIDER_NOT_CONFIGURED", "未配置可灵 API Key")
                    resp = client.get(
                        f"{KLING_BASE}/v1/images/omni-image/{quote(task_id, safe='')}",
                        headers={"Authorization": f"Bearer {kling_bearer}"},
                    )
                    if resp.status_code != 200:
                        raise ApiError(502, "KLING_POLL_FAILED", f"查询可灵任务状态失败（HTTP {resp.status_code}）")
                    data = (resp.json() or {}).get("data") or {}
                    t_status = str(data.get("task_status") or "").lower()
                    if t_status == "succeed":
                        remote_status = "succeeded"
                        images = ((data.get("task_result") or {}).get("images") or data.get("images") or [])
                        result_url = str(images[0].get("url") if images and isinstance(images[0], dict) else "")
                    elif t_status == "failed":
                        remote_status = "failed"
                        err_msg = str(data.get("task_status_msg") or "可灵试衣生成失败")[:200]

                result_file = ""
                if remote_status == "succeeded":
                    if not result_url:
                        remote_status = "failed"
                        err_msg = "服务商已完成任务但未返回图片链接"
                    else:
                        result_file = self._download_result(client, job_id, result_url)
        except ApiError:
            raise
        except Exception:
            raise ApiError(503, "PHOTO_TRYON_POLL_ERROR", "查询高清试穿进度失败，请稍后重试") from None

        if remote_status in {"succeeded", "failed"}:
            self._finish_job(job_id, remote_status, err_msg, result_file)
        return self.get_job_record(job_id)

    def read_asset(self, job_id: str, kind: str) -> bytes:
        job = self.get_job_record(job_id)
        if kind not in {"person", "result"}:
            raise ApiError(404, "ASSET_NOT_FOUND", "图片不存在")
        filename = f"{job['id']}-{kind}.png"
        path = (self.assets_dir / filename).resolve()
        if path.parent != self.assets_dir.resolve() or not path.exists():
            raise ApiError(404, "ASSET_NOT_FOUND", "图片尚未生成或已被删除")
        return path.read_bytes()

    def delete_job(self, job_id: str) -> dict:
        job = self.get_job_record(job_id)
        with self.lock:
            with closing(self._connect()) as db, db:
                db.execute("DELETE FROM photo_jobs WHERE id=?", (job_id,))
            for suffix in ("person", "result"):
                (self.assets_dir / f"{job_id}-{suffix}.png").unlink(missing_ok=True)
        return {"deleted": True, "id": job["id"]}
