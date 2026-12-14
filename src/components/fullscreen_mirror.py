"""
FitVision 2.0 - 沉浸全屏魔镜组件 (Fullscreen Mirror Component)
职责：
1. 100% 全屏独占，彻底销毁系统顶栏与四周所有固定遮挡条；
2. 顶部右上角提供唯一且绝不重叠的 [✕ 退出全屏] 按钮；
3. 底部极简磨砂 HUD 控制胶囊：鼠标移动或操作时优雅淡入，3 秒无操作自动淡出隐藏。
"""

from typing import Callable, Optional
from nicegui import ui

def create_fullscreen_mirror(
    on_exit_fullscreen: Callable[[], None],
    on_toggle_camera: Callable[[], None],
    on_toggle_mirror: Callable[[], None],
    on_next_garment: Callable[[], None],
    on_prev_garment: Callable[[], None],
    on_clear_outfit: Callable[[], None],
    is_active: bool = False
):
    wrapper_classes = 'fullscreen-mirror-wrapper' + ('' if is_active else ' hidden')
    
    with ui.element('div').props('id="fullscreen-mirror-modal"').classes(wrapper_classes):
        # 视频渲染目标 (全屏镜像)
        ui.element('video').props(
            'id="camera-video-full" autoplay playsinline muted'
        ).classes('fullscreen-video-feed')

        # 换装远程流目标
        ui.element('video').props(
            'id="vton-video-full" autoplay playsinline'
        ).classes('fullscreen-video-feed').style('display: none;')

        # 待机占位指示
        with ui.element('div').props('id="simulated-camera-full"').classes('absolute inset-0 flex flex-col items-center justify-center text-center p-8'):
            ui.label('🪞').classes('text-6xl mb-4')
            ui.label('全屏沉浸试衣魔镜').classes('text-2xl font-serif font-bold text-stone-200 mb-2')
            ui.label('点击下方「📷 相机」开启实时试衣').classes('text-sm text-stone-400')

        # 顶部右上角清晰无遮挡退出按钮
        ui.button(
            '✕ 退出全屏',
            on_click=on_exit_fullscreen
        ).classes('fullscreen-exit-btn').props('flat no-caps')

        # 底部智能 HUD 浮动胶囊 (3秒无操作自动隐藏)
        with ui.element('div').props('id="fullscreen-hud-dock"').classes('fullscreen-hud-dock'):
            ui.button('📷 相机', on_click=on_toggle_camera).classes('hud-btn').props('flat no-caps')
            ui.button('🪞 翻转', on_click=on_toggle_mirror).classes('hud-btn').props('flat no-caps')
            ui.button('📸 抓拍', on_click=lambda: ui.run_javascript("takeTryonSnapshot()")).classes('hud-btn text-amber-300').props('flat no-caps')
            ui.button('◀ 上一件', on_click=on_prev_garment).classes('hud-btn').props('flat no-caps')
            ui.button('下一件 ▶', on_click=on_next_garment).classes('hud-btn').props('flat no-caps')
            ui.button('🧹 清空', on_click=on_clear_outfit).classes('hud-btn text-stone-400').props('flat no-caps')

        # 客户端 JavaScript 注入：实现鼠标移动时 HUD 浮现并在 3 秒无动作后自动淡出
        ui.add_head_html("""
        <script>
        (function() {
            let hudTimer = null;
            function initFullscreenHUD() {
                const modal = document.getElementById('fullscreen-mirror-modal');
                const hud = document.getElementById('fullscreen-hud-dock');
                if (!modal || !hud) return;

                function showHUD() {
                    hud.classList.add('hud-active');
                    clearTimeout(hudTimer);
                    hudTimer = setTimeout(() => {
                        hud.classList.remove('hud-active');
                    }, 3000);
                }

                modal.addEventListener('mousemove', showHUD);
                modal.addEventListener('touchstart', showHUD);
            }
            window.addEventListener('DOMContentLoaded', initFullscreenHUD);
            setTimeout(initFullscreenHUD, 1000);
        })();
        </script>
        """)
