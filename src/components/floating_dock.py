"""
FitVision 2.0 - 镜底唯一浮岛控制舱 (Floating Dock Component)
职责：
1. 镜底单一控制入口，彻底清除散落四周的重复按钮；
2. 包含相机控制、画面镜像、开始换装、清空装扮与全屏切换。
"""

from typing import Callable, Optional
from nicegui import ui

def create_floating_dock(
    on_toggle_camera: Callable[[], None],
    on_toggle_mirror: Callable[[], None],
    on_toggle_tryon: Callable[[], None],
    on_clear_outfit: Callable[[], None],
    on_enter_fullscreen: Callable[[], None],
    on_take_snapshot: Optional[Callable[[], None]] = None,
    is_camera_active: bool = False,
    is_tryon_active: bool = False
):
    with ui.element('div').classes('mirror-floating-dock'):
        # 相机开关
        cam_label = '⏹ 关闭相机' if is_camera_active else '📷 开启相机'
        cam_class = 'dock-action-btn' + (' text-red-600' if is_camera_active else '')
        ui.button(
            cam_label,
            on_click=on_toggle_camera
        ).classes(cam_class).props('flat no-caps')

        # 镜像翻转
        ui.button(
            '🪞 镜像',
            on_click=on_toggle_mirror
        ).classes('dock-action-btn').props('flat no-caps')

        # 实时换装触发 (主激发动作)
        tryon_label = '⏹ 停止试穿' if is_tryon_active else '✨ 实时换装'
        tryon_class = 'dock-action-btn primary' if not is_tryon_active else 'dock-action-btn bg-amber-600 text-white'
        ui.button(
            tryon_label,
            on_click=on_toggle_tryon
        ).classes(tryon_class).props('flat no-caps')

        # 拍照截屏快照
        ui.button(
            '📸 快照',
            on_click=on_take_snapshot or (lambda: ui.run_javascript("takeTryonSnapshot()"))
        ).classes('dock-action-btn text-amber-700 hover:text-amber-900').props('flat no-caps')

        # 清空装扮
        ui.button(
            '🧹 清空',
            on_click=on_clear_outfit
        ).classes('dock-action-btn text-stone-500 hover:text-stone-900').props('flat no-caps')

        # 沉浸全屏
        ui.button(
            '🖥️ 全屏',
            on_click=on_enter_fullscreen
        ).classes('dock-action-btn text-stone-700 hover:text-stone-900').props('flat no-caps')
