"""
FitVision 2.0 - 试衣大厅主视图 (Runway View)
架构：
- 严格 6:4 黄金平视视口 (左侧 58% 时装立身主镜，右侧 42% 买手挂衣架)
- 视线居中水平对齐，彻底清除右侧空旷留白与散乱重复按键。
"""

from typing import Dict, Any, Callable, Optional
from nicegui import ui
from src.components.studio_mirror import create_studio_mirror
from src.components.boutique_rack import create_boutique_rack
from src.services.wardrobe_service import WardrobeService

def render_runway_view(
    wardrobe_service: WardrobeService,
    current_category: str,
    search_query: str,
    on_select_category: Callable[[str], None],
    on_search: Callable[[str], None],
    on_toggle_wear: Callable[[str], None],
    on_clear_worn: Callable[[], None],
    on_toggle_camera: Callable[[], None],
    on_toggle_mirror: Callable[[], None],
    on_toggle_tryon: Callable[[], None],
    on_enter_fullscreen: Callable[[], None],
    on_take_snapshot: Optional[Callable[[], None]] = None,
    is_camera_active: bool = False,
    is_tryon_active: bool = False
):
    items = wardrobe_service.list_items(
        category=current_category,
        search_query=search_query
    )
    categories = wardrobe_service.get_categories()
    worn_items = wardrobe_service.get_worn_items()

    with ui.element('div').classes('runway-wrapper w-full'):
        with ui.element('div').classes('runway-grid'):
            # 左侧 58% 时装立身主镜
            with ui.column().classes('w-full h-full'):
                create_studio_mirror(
                    on_toggle_camera=on_toggle_camera,
                    on_toggle_mirror=on_toggle_mirror,
                    on_toggle_tryon=on_toggle_tryon,
                    on_clear_outfit=on_clear_worn,
                    on_enter_fullscreen=on_enter_fullscreen,
                    on_take_snapshot=on_take_snapshot,
                    is_camera_active=is_camera_active,
                    is_tryon_active=is_tryon_active
                )

            # 右侧 42% 买手精选衣架
            with ui.column().classes('w-full h-full'):
                create_boutique_rack(
                    items=items,
                    categories=categories,
                    selected_category=current_category,
                    search_query=search_query,
                    worn_items=worn_items,
                    on_select_category=on_select_category,
                    on_search=on_search,
                    on_toggle_wear=on_toggle_wear,
                    on_clear_worn=on_clear_worn
                )
