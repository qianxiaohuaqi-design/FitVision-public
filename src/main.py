"""
FitVision 2.0 - 高奢买手店级个人数字衣橱与实时 AI 试衣系统
主程序调度入口 (Main Application Entry Point)
遵照工程宪章：分层解耦，高内聚低耦合，集成 FastAPI 与 NiceGUI。
"""

import os
import sys
import time
import json
from pathlib import Path
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from nicegui import app, ui

SRC_DIR = Path(__file__).resolve().parent
WORK_DIR = SRC_DIR.parent
if str(WORK_DIR) not in sys.path:
    sys.path.insert(0, str(WORK_DIR))

from src.config import HOST, PORT, STATIC_DIR, ASSETS_DIR
from src.services.wardrobe_service import WardrobeService
from src.services.provider_service import ProviderService
from src.services.stylist_service import StylistService
from src.services.character_service import CharacterService
from src.services.llm_service import LLMService
from src.services.session_service import SessionService
from src.api.realtime import create_realtime_router
from src.api.platform import install_platform
from src.application import Application

from src.components.header import create_header
from src.components.fullscreen_mirror import create_fullscreen_mirror
from src.components.stylist_drawer import create_stylist_drawer
from src.views.runway_view import render_runway_view
from src.views.wardrobe_view import render_wardrobe_view
from src.views.guide_view import render_guide_view

# 1. 基础服务实例初始化
wardrobe_service = WardrobeService()
provider_service = ProviderService()
stylist_service = StylistService()
character_service = CharacterService()
context = Application(WORK_DIR / "data", wardrobe=wardrobe_service, settings_path=WORK_DIR / ".env",
                      provider=provider_service, external_enabled=os.getenv("FITVISION_ALLOW_EXTERNAL", "0") == "1",
                      local_vault=True)
llm_service = LLMService()
session_service = SessionService(WORK_DIR / "data" / "realtime_sessions.sqlite3")
app.include_router(create_realtime_router(provider_service, session_service,
                   external_enabled=context.external_enabled, vault=context.vault))
install_platform(app, context)

# 2. 静态目录挂载
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/fitvision_static", StaticFiles(directory=str(STATIC_DIR)), name="fitvision_static")
os.makedirs(ASSETS_DIR, exist_ok=True)
app.mount("/wardrobe_assets", StaticFiles(directory=str(ASSETS_DIR)), name="wardrobe_assets")

# 3. 核心 REST API 路由 (供前端与底层换装引擎通信)
@app.get("/api/v1/health")
def api_health():
    return {"status": "ok", "app": "FitVision 2.0", "version": "2.0.0"}

@app.get("/api/v1/wardrobe/items")
def api_list_items(category: str = None, search: str = None):
    return wardrobe_service.list_items(category=category, search_query=search)

@app.post("/api/v1/wardrobe/wear")
def api_toggle_wear(payload: dict):
    item_id = payload.get("item_id")
    if not item_id:
        raise HTTPException(status_code=400, detail="item_id required")
    return wardrobe_service.toggle_wear(item_id)

@app.post("/api/v1/stylist/analyze")
def api_analyze_stylist():
    worn = wardrobe_service.get_worn_items()
    return stylist_service.analyze_worn_outfit(worn)

# 4. 前端全局页面装配
@ui.page("/legacy/")
def atelier_main_page():
    # 注入样式与底层音视频状态机
    ui.add_head_html(f'<link rel="stylesheet" href="/static/css/atelier.css?t={int(time.time())}">')
    ui.add_head_html('<script type="module" src="/static/js/vton_engine_unified.js"></script>')
    ui.add_head_html("""
    <script>
    let globalWebcamStream = null;
    let isCameraMirrored = true;

    async function toggleWebcamFeed() {
        if (globalWebcamStream) {
            globalWebcamStream.getTracks().forEach(t => t.stop());
            globalWebcamStream = null;
            ['camera-video-split', 'camera-video-full', 'vton-video-split', 'vton-video-full'].forEach(id => {
                const el = document.getElementById(id);
                if (el) { el.srcObject = null; el.style.display = 'none'; }
            });
            const ph = document.getElementById('mirror-placeholder');
            if (ph) ph.style.display = 'flex';
            const phFull = document.getElementById('simulated-camera-full');
            if (phFull) phFull.style.display = 'flex';
            if (window.FitVisionVTON) {
                await window.FitVisionVTON.stop();
            }
            return false;
        } else {
            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
                    audio: false
                });
                globalWebcamStream = stream;
                ['camera-video-split', 'camera-video-full'].forEach(id => {
                    const el = document.getElementById(id);
                    if (el) {
                        el.srcObject = stream;
                        el.style.display = 'block';
                        el.style.transform = isCameraMirrored ? 'scaleX(-1)' : 'scaleX(1)';
                    }
                });
                const ph = document.getElementById('mirror-placeholder');
                if (ph) ph.style.display = 'none';
                const phFull = document.getElementById('simulated-camera-full');
                if (phFull) phFull.style.display = 'none';
                return true;
            } catch (e) {
                console.error('Camera error:', e);
                alert('摄像头打开失败，请确认允许浏览器访问摄像头权限');
                return false;
            }
        }
    }

    function toggleCameraMirror() {
        isCameraMirrored = !isCameraMirrored;
        const transformValue = isCameraMirrored ? 'scaleX(-1)' : 'scaleX(1)';
        ['camera-video-split', 'camera-video-full', 'vton-video-split', 'vton-video-full'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.transform = transformValue;
        });
        return isCameraMirrored;
    }

    async function startVtonEngine(providerId) {
        if (providerId !== 'mock_realtime' && !window.confirm(
            '开始后会向服务商发送本次摄像头视频和所选服装，可能产生费用。当前远端停止/停费尚未完成实测。是否继续？')) {
            return {ok: false, cancelled: true};
        }
        if (!globalWebcamStream) {
            const ok = await toggleWebcamFeed();
            if (!ok) return {ok: false};
        }
        if (window.FitVisionVTON) {
            if (!await window.FitVisionVTON.setProvider(providerId)) return {ok: false};
            return await window.FitVisionVTON.connect(globalWebcamStream, {consent: true});
        }
        return {ok: false};
    }

    async function stopVtonEngine() {
        if (window.FitVisionVTON) {
            return await window.FitVisionVTON.stop();
        }
    }

    function triggerVtonGarmentHotSwitch(imageUrl, name, category) {
        if (window.FitVisionVTON && (window.FitVisionVTON.status === 'generating' || window.FitVisionVTON.status === 'ready')) {
            window.FitVisionVTON.setImage(imageUrl, { prompt: name, category: category });
        }
    }

    function takeTryonSnapshot() {
        const video = (document.getElementById('vton-video-split') && document.getElementById('vton-video-split').style.display !== 'none')
            ? document.getElementById('vton-video-split')
            : ((document.getElementById('vton-video-full') && document.getElementById('vton-video-full').style.display !== 'none')
                ? document.getElementById('vton-video-full')
                : (document.getElementById('camera-video-split') || document.getElementById('camera-video-full')));

        if (!video || !video.videoWidth) {
            alert('请先开启相机或启动换装后再进行快照拍摄');
            return;
        }
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');

        if (isCameraMirrored) {
            ctx.translate(canvas.width, 0);
            ctx.scale(-1, 1);
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        // 绘制高奢 FitVision Atelier 水印
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = 'rgba(26, 26, 26, 0.65)';
        ctx.fillRect(24, canvas.height - 76, 360, 52);
        ctx.font = 'bold 18px serif';
        ctx.fillStyle = '#f5f5f4';
        ctx.fillText('FITVISION · ATELIER', 38, canvas.height - 44);
        ctx.font = '12px sans-serif';
        ctx.fillStyle = '#a8a29e';
        ctx.fillText(new Date().toLocaleDateString() + ' Haute Couture Virtual Try-on', 38, canvas.height - 24);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = `FitVision_Snapshot_${Date.now()}.jpg`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }
    </script>
    """)

    # 运行时状态
    state = {
        "active_tab": "runway",
        "stylist_open": False,
        "fullscreen_active": False,
        "current_category": "全部",
        "search_query": "",
        "is_camera_active": False,
        "is_tryon_active": False,
        "active_provider": "decart_lucy",  # 默认使用公网实时 WebRTC 换装引擎
        "stylist_analysis": stylist_service.analyze_worn_outfit(wardrobe_service.get_worn_items()),
        "chat_history": []
    }

    # 顶层布局容器
    content_area = ui.column().classes('w-full min-h-screen')

    def render_content():
        content_area.clear()
        with content_area:
            # 顶部高奢导航栏 (全屏魔镜下不渲染以实现纯净 HUD)
            if not state["fullscreen_active"]:
                create_header(
                    active_tab=state["active_tab"],
                    on_tab_change=set_active_tab,
                    on_toggle_stylist=toggle_stylist,
                    on_enter_fullscreen=enter_fullscreen
                )

            # 主视图切换
            if state["active_tab"] == "runway":
                render_runway_view(
                    wardrobe_service=wardrobe_service,
                    current_category=state["current_category"],
                    search_query=state["search_query"],
                    on_select_category=set_category,
                    on_search=set_search,
                    on_toggle_wear=handle_toggle_wear,
                    on_clear_worn=handle_clear_worn,
                    on_toggle_camera=toggle_camera,
                    on_toggle_mirror=toggle_mirror,
                    on_toggle_tryon=toggle_tryon,
                    on_enter_fullscreen=enter_fullscreen,
                    on_take_snapshot=take_snapshot,
                    is_camera_active=state["is_camera_active"],
                    is_tryon_active=state["is_tryon_active"]
                )
            elif state["active_tab"] == "wardrobe":
                render_wardrobe_view(
                    wardrobe_service=wardrobe_service,
                    on_toggle_wear=handle_toggle_wear,
                    on_refresh=render_content
                )
            elif state["active_tab"] == "settings":
                ui.link("在原 V9 设置中管理 Decart 和 AI 凭据", "/studio/index.html?view=settings")
            elif state["active_tab"] == "guide":
                render_guide_view()

            # 全屏沉浸魔镜组件 (100% 视口无遮挡)
            create_fullscreen_mirror(
                on_exit_fullscreen=exit_fullscreen,
                on_toggle_camera=toggle_camera,
                on_toggle_mirror=toggle_mirror,
                on_next_garment=next_garment,
                on_prev_garment=prev_garment,
                on_clear_outfit=handle_clear_worn,
                is_active=state["fullscreen_active"]
            )

            # AI 造型顾问滑出抽屉 (穿搭建议及对话)
            create_stylist_drawer(
                is_open=state["stylist_open"],
                on_close=toggle_stylist,
                on_refresh_analysis=refresh_stylist_analysis,
                on_daily_mix=get_daily_mix,
                analysis_data=state["stylist_analysis"],
                character_service=character_service,
                llm_service=llm_service,
                worn_items_getter=wardrobe_service.get_worn_items,
                chat_history=state["chat_history"]
            )

    # 状态更新回调函数群
    def set_active_tab(tab: str):
        state["active_tab"] = tab
        render_content()

    def set_category(cat: str):
        state["current_category"] = cat
        render_content()

    def set_search(query: str):
        state["search_query"] = query
        render_content()

    def toggle_stylist():
        state["stylist_open"] = not state["stylist_open"]
        render_content()

    def enter_fullscreen():
        state["fullscreen_active"] = True
        render_content()

    def exit_fullscreen():
        state["fullscreen_active"] = False
        render_content()

    async def toggle_camera():
        try:
            state["is_camera_active"] = bool(await ui.run_javascript("return await toggleWebcamFeed()", timeout=20))
            if not state["is_camera_active"]:
                state["is_tryon_active"] = False
                ui.notify("本地相机已关闭；云端停止状态请查看镜面提示", color="warning")
        except Exception:
            ui.notify("相机操作未确认，请检查浏览器权限和连接", color="warning")
        render_content()

    def toggle_mirror():
        ui.run_javascript("toggleCameraMirror()")

    async def toggle_tryon():
        if state.get("tryon_busy"):
            return
        state["tryon_busy"] = True
        try:
            if state["is_tryon_active"]:
                result = await ui.run_javascript("return await stopVtonEngine()", timeout=20)
                state["is_tryon_active"] = False
                ui.notify("本地操作已结束；未声明远端停费" if result and result.get("ok") else "停止未获远端确认，费用状态未知；可重试停止", color="warning")
            else:
                # Uncertain sessions must be stopped again, never replaced by a fresh paid dial.
                result = await ui.run_javascript(
                    "return window.FitVisionVTON?.status === 'uncertain' ? await stopVtonEngine() : "
                    f"await startVtonEngine({json.dumps(state['active_provider'])})", timeout=40)
                state["is_tryon_active"] = bool(result and result.get("ok"))
                if state["is_tryon_active"]:
                    state["is_camera_active"] = True
                    ui.notify("连接操作完成；视频与试衣效果以实际画面为准", color="info")
                elif not result or not result.get("cancelled"):
                    ui.notify("连接或停止未完成，请查看镜面状态；不会自动重试", color="warning")
        except Exception:
            ui.notify("操作未确认，请检查镜面状态；不会自动重新连接", color="warning")
        finally:
            state["tryon_busy"] = False
        render_content()

    def take_snapshot():
        ui.run_javascript("takeTryonSnapshot()")
        ui.notify("已捕获高定试穿快照并导出下载", color="positive")

    def handle_toggle_wear(item_id: str):
        res = wardrobe_service.toggle_wear(item_id)
        if res.get("success"):
            action_desc = "穿上" if res.get("action") == "put_on" else "脱下"
            item = res.get("item", {})
            item_name = item.get("name", "单品")
            ui.notify(f"已{action_desc}「{item_name}」", color="positive")

            # 若换装引擎处于活跃状态，触发热换装
            if state["is_tryon_active"] and res.get("action") == "put_on":
                img_url = item.get("image_url", "")
                cat = item.get("category", "")
                ui.run_javascript(f"triggerVtonGarmentHotSwitch({json.dumps(img_url)}, {json.dumps(item_name)}, {json.dumps(cat)})")

            # 联动刷新顾问诊断
            state["stylist_analysis"] = stylist_service.analyze_worn_outfit(wardrobe_service.get_worn_items())
            render_content()

    def handle_clear_worn():
        wardrobe_service.clear_worn()
        state["stylist_analysis"] = stylist_service.analyze_worn_outfit({})
        ui.notify("已脱下所有单品", color="info")
        render_content()

    def next_garment():
        items = wardrobe_service.items
        if not items:
            return
        worn = wardrobe_service.get_worn_items()
        curr_id = list(worn.values())[0].get("id") if worn else None
        next_item = items[0]
        if curr_id:
            for idx, it in enumerate(items):
                if it.get("id") == curr_id and idx + 1 < len(items):
                    next_item = items[idx + 1]
                    break
        handle_toggle_wear(next_item["id"])

    def prev_garment():
        items = wardrobe_service.items
        if not items:
            return
        worn = wardrobe_service.get_worn_items()
        curr_id = list(worn.values())[0].get("id") if worn else None
        prev_item = items[-1]
        if curr_id:
            for idx, it in enumerate(items):
                if it.get("id") == curr_id and idx - 1 >= 0:
                    prev_item = items[idx - 1]
                    break
        handle_toggle_wear(prev_item["id"])

    async def set_provider(pid: str):
        try:
            changed = await ui.run_javascript(f"return await window.FitVisionVTON?.setProvider({json.dumps(pid)})", timeout=20)
            if changed:
                state["active_provider"] = pid
                ui.notify("服务商已选择，尚未开始试衣", color="info")
            else:
                ui.notify("当前停止状态未确认，未切换服务商", color="warning")
        except Exception:
            ui.notify("服务商切换未确认", color="warning")
        render_content()

    def refresh_stylist_analysis():
        state["stylist_analysis"] = stylist_service.analyze_worn_outfit(wardrobe_service.get_worn_items())
        ui.notify("已根据当前装扮重新生成造型报告", color="positive")
        render_content()

    def get_daily_mix():
        mix = stylist_service.get_daily_recommendation(wardrobe_service.items)
        state["stylist_analysis"] = {
            "title": mix["theme"],
            "score": "96",
            "summary": mix["styling_tip"],
            "silhouette_advice": "推荐主色系与辅色系搭配，营造松弛有度的高奢穿搭气场。",
            "color_harmony": f"精选色盘: {', '.join(mix.get('colors', []))}",
            "occasion_tags": ["今日特选", "画廊漫步"]
        }
        ui.notify("已生成今日精选搭配灵感", color="positive")
        render_content()

    # 首次加载渲染
    render_content()

# 启动方法
def start_app():
    print(f"==================================================")
    print(f"  FitVision 2.0 (Atelier Edition) is running on:")
    print(f"  http://{HOST}:{PORT}")
    print(f"==================================================")
    ui.run(
        host=HOST,
        port=PORT,
        title="FitVision 2.0 - 高奢买手店数字衣橱与实时换装",
        favicon="🪞",
        reload=os.getenv("FITVISION_RELOAD", "1") == "1",
        uvicorn_reload_dirs=str(STATIC_DIR.parent),
        show=False
    )

if __name__ in {"__main__", "__mp_main__"}:
    start_app()
