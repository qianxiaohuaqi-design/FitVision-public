"""
FitVision 2.0 - 顶部高奢导航栏组件 (Header Component)
高度 56px，包含品牌标识、主视图选项卡、AI 造型抽屉开关与全屏魔镜入口。
"""

from typing import Callable
from nicegui import ui

def create_header(
    active_tab: str,
    on_tab_change: Callable[[str], None],
    on_toggle_stylist: Callable[[], None],
    on_enter_fullscreen: Callable[[], None]
):
    with ui.element('header').classes(
        'atelier-header w-full flex items-center justify-between px-8 z-50'
    ):
        # 品牌区
        with ui.row().classes('items-center gap-3'):
            with ui.element('div').classes(
                'w-8 h-8 rounded-full bg-stone-900 text-stone-100 flex items-center justify-center font-serif text-sm font-bold shadow-sm'
            ):
                ui.label('FV')
            with ui.row().classes('items-baseline gap-2'):
                ui.label('FitVision').classes('atelier-brand-title')
                ui.label('ATELIER').classes(
                    'text-[10px] tracking-widest font-extrabold text-stone-400 font-sans'
                )

        # 核心三大视图选项卡
        with ui.row().classes('items-center gap-2 bg-stone-100/60 p-1 rounded-full border border-stone-200/50'):
            tabs = [
                ("runway", "🪞 试衣大厅"),
                ("wardrobe", "🛍️ 数字衣橱"),
                ("settings", "⚙️ 引擎配置"),
                ("guide", "📖 使用说明")
            ]
            for tab_id, tab_label in tabs:
                is_active = (active_tab == tab_id)
                btn_classes = 'nav-tab-btn' + (' active' if is_active else '')
                ui.button(
                    tab_label,
                    on_click=lambda t=tab_id: on_tab_change(t)
                ).classes(btn_classes).props('flat no-caps')

        # 快捷功能区：AI 顾问 & 全屏沉浸魔镜
        with ui.row().classes('items-center gap-3'):
            # 穿搭造型顾问抽屉按钮
            ui.button(
                '✨ 造型诊断',
                on_click=on_toggle_stylist
            ).classes(
                'px-4 py-1.5 rounded-full text-xs font-bold border border-amber-300 bg-amber-50/80 text-amber-900 hover:bg-amber-100 transition-all shadow-xs'
            ).props('flat no-caps')

            # 沉浸全屏魔镜入口
            ui.button(
                '🖥️ 沉浸魔镜',
                on_click=on_enter_fullscreen
            ).classes(
                'px-4 py-1.5 rounded-full text-xs font-bold bg-stone-900 text-white hover:bg-stone-800 transition-all shadow-sm'
            ).props('flat no-caps')
