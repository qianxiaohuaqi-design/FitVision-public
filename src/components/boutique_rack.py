"""
FitVision 2.0 - 买手精选衣架组件 (Boutique Rack Component)
职责：
1. 右侧 42% 买手挂衣架，双列精美卡片陈列；
2. 分类药丸快速过滤与搜索；
3. 单击卡片即穿即脱，底部联动显示已穿槽位托盘。
"""

from typing import List, Dict, Any, Callable
from nicegui import ui

def create_boutique_rack(
    items: List[Dict[str, Any]],
    categories: List[str],
    selected_category: str,
    search_query: str,
    worn_items: Dict[str, Any],
    on_select_category: Callable[[str], None],
    on_search: Callable[[str], None],
    on_toggle_wear: Callable[[str], None],
    on_clear_worn: Callable[[], None]
):
    with ui.element('div').classes('boutique-rack-container w-full h-full'):
        # 衣架顶栏
        with ui.element('div').classes('rack-header'):
            with ui.row().classes('items-baseline gap-2'):
                ui.label('买手精选衣架').classes('font-serif text-lg font-bold text-stone-900')
                ui.label(f'{len(items)} 件单品').classes('text-xs font-semibold text-stone-400')

            # 搜索框
            search_inp = ui.input(
                placeholder='搜索单品名称/风格...',
                value=search_query,
                on_change=lambda e: on_search(e.value)
            ).classes('w-44 text-xs').props('dense rounded outlined')

        # 分类胶囊药丸横滑栏
        with ui.element('div').classes('rack-category-pills'):
            for cat in categories:
                is_active = (selected_category == cat)
                pill_class = 'category-pill' + (' active' if is_active else '')
                ui.button(
                    cat,
                    on_click=lambda c=cat: on_select_category(c)
                ).classes(pill_class).props('flat no-caps dense')

        # 双列精品瀑布流画廊
        with ui.element('div').classes('boutique-waterfall-scroll'):
            if not items:
                with ui.column().classes('col-span-2 py-16 items-center justify-center text-center text-stone-400 gap-2'):
                    ui.label('🛍️').classes('text-4xl')
                    ui.label('未找到符合条件的服装单品').classes('text-sm font-medium')
            else:
                worn_ids = {item.get('id') for item in worn_items.values() if item}
                for garment in items:
                    g_id = garment.get('id', '')
                    g_name = garment.get('name', '未命名')
                    g_cat = garment.get('category', '单品')
                    g_img = garment.get('image_url', '')
                    is_worn = (g_id in worn_ids)

                    card_class = 'garment-card' + (' worn' if is_worn else '')
                    with ui.element('div').classes(card_class).on(
                        'click', lambda _, gid=g_id: on_toggle_wear(gid)
                    ):
                        # 图片封面
                        with ui.element('div').classes('garment-thumb-wrap'):
                            if g_img:
                                ui.image(g_img).classes('garment-thumb')
                            else:
                                with ui.element('div').classes('w-full h-full flex items-center justify-center bg-stone-100 text-stone-400 text-2xl'):
                                    ui.label('👗')

                            # 已穿标志
                            if is_worn:
                                with ui.element('div').classes('garment-badge-worn'):
                                    ui.label('✓ 试穿中')

                        # 底部描述
                        with ui.element('div').classes('garment-info-box'):
                            ui.label(g_name).classes('garment-name')
                            with ui.row().classes('justify-between items-center'):
                                ui.label(g_cat).classes('garment-sub')
                                ui.label('点击试穿' if not is_worn else '点击脱下').classes(
                                    'text-[11px] font-bold ' + ('text-amber-700' if is_worn else 'text-stone-400')
                                )

        # 底部已穿槽位托盘
        with ui.element('div').classes('worn-tray-container'):
            with ui.row().classes('items-center gap-2 flex-1 overflow-x-auto'):
                ui.label('已穿槽位:').classes('text-xs font-bold text-stone-500 whitespace-nowrap')
                if not worn_items:
                    ui.label('未试穿任何单品').classes('text-xs text-stone-400 italic')
                else:
                    for cat, garment in worn_items.items():
                        if garment:
                            with ui.element('div').classes('worn-chip'):
                                ui.label(f'{cat}: {garment.get("name", "")}')
                                ui.button(
                                    '✕',
                                    on_click=lambda _, gid=garment.get('id'): on_toggle_wear(gid)
                                ).classes('text-[10px] p-0 min-h-0 text-stone-400 hover:text-stone-900').props('flat dense')

            if worn_items:
                ui.button(
                    '全部脱下',
                    on_click=on_clear_worn
                ).classes('text-xs text-stone-500 hover:text-stone-900 whitespace-nowrap').props('flat dense no-caps')
