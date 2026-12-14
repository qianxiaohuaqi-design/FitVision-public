"""
FitVision 2.0 - 时装立身主镜组件 (Studio Mirror Component)
职责：
1. 3:4 黄金画幅时装立身镜，承载实时摄像头视频与换装 WebRTC 流；
2. 顶部微弱状态药丸 (单点状态，绝不抢占视线)；
3. 底部悬浮单一浮岛控制舱。
"""

from typing import Callable, Optional
from nicegui import ui
from .floating_dock import create_floating_dock

def create_studio_mirror(
    on_toggle_camera: Callable[[], None],
    on_toggle_mirror: Callable[[], None],
    on_toggle_tryon: Callable[[], None],
    on_clear_outfit: Callable[[], None],
    on_enter_fullscreen: Callable[[], None],
    on_take_snapshot: Optional[Callable[[], None]] = None,
    is_camera_active: bool = False,
    is_tryon_active: bool = False,
    status_text: str = "摄影棚立身试衣镜 · 就绪"
):
    with ui.element('div').classes('studio-mirror-container w-full h-full relative'):
        # 顶部微型状态浮条 (半透明极简)
        with ui.row().classes(
            'absolute top-4 left-5 right-5 justify-between items-center z-20 pointer-events-none'
        ):
            with ui.row().classes('items-center gap-2 bg-black/40 backdrop-blur-md px-3 py-1 rounded-full border border-white/10'):
                ui.element('div').classes('w-2 h-2 rounded-full bg-emerald-400 animate-pulse')
                ui.label(status_text).classes('text-[11px] font-medium text-stone-200 tracking-wide')

            with ui.row().classes('items-center gap-1.5 bg-black/40 backdrop-blur-md px-3 py-1 rounded-full border border-white/10'):
                ui.label('3:4 黄金画幅').classes('text-[10px] text-stone-400')

        # 视频渲染容器
        # 1. 活跃视频标签 (实时 WebRTC / 本地摄象头)
        ui.element('video').props(
            'id="camera-video-split" autoplay playsinline muted'
        ).classes('mirror-video-feed').style('display: none;')

        # 2. 换装渲染视频标签 (Decart / Vidu 远程流)
        ui.element('video').props(
            'id="vton-video-split" autoplay playsinline'
        ).classes('mirror-video-feed').style('display: none;')

        # 3. 待机占位指示
        with ui.element('div').props('id="mirror-placeholder"').classes('mirror-placeholder-box p-8 text-center'):
            with ui.element('div').classes('w-20 h-20 rounded-full bg-stone-900/80 border border-white/15 flex items-center justify-center text-3xl shadow-xl mb-2'):
                ui.label('🪞')
            ui.label('时装立身主镜待机中').classes('text-lg font-bold text-stone-200 font-serif')
            ui.label('点击下方「📷 开启相机」开启低延迟高清试衣体验').classes('text-xs text-stone-400 max-w-xs')

        # 底部唯一悬浮浮岛控制舱
        create_floating_dock(
            on_toggle_camera=on_toggle_camera,
            on_toggle_mirror=on_toggle_mirror,
            on_toggle_tryon=on_toggle_tryon,
            on_clear_outfit=on_clear_outfit,
            on_enter_fullscreen=on_enter_fullscreen,
            on_take_snapshot=on_take_snapshot,
            is_camera_active=is_camera_active,
            is_tryon_active=is_tryon_active
        )
