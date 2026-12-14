"""
FitVision 2.0 - 数字衣橱买手画廊视图 (Wardrobe View)
职责：
1. 大网格精品陈列全量服装单品与自定义套装；
2. 支持分类过滤、搜索、多维排序与穿戴槽位联动；
3. 支持单品真机上传落盘与防误触删除二次确认；
4. 支持保存当前穿搭为「自定义精选套装」并一键试穿。
"""

import time
from typing import Callable, Optional
from nicegui import ui, events
from src.services.wardrobe_service import WardrobeService

def render_wardrobe_view(
    wardrobe_service: WardrobeService,
    on_toggle_wear: Callable[[str], None],
    on_refresh: Callable[[], None]
):
    # 状态
    view_state = {
        "category": "全部",
        "search": "",
        "sort_by": "默认排序"
    }

    categories = wardrobe_service.get_categories()
    worn_items = wardrobe_service.get_worn_items()
    worn_ids = {item.get('id') for item in worn_items.values() if item}

    with ui.column().classes('max-w-7xl mx-auto w-full px-8 py-6 gap-6'):
        # 头部标题与核心操作栏
        with ui.row().classes('w-full justify-between items-center'):
            with ui.column().classes('gap-1'):
                ui.label('数字衣橱 · 私享高定画廊').classes('font-serif text-2xl font-bold text-stone-900')
                total_count = len(wardrobe_service.items)
                worn_count = len(worn_ids)
                ui.label(f'收录 {total_count} 件时装单品 · 当前上身 {worn_count} 件 · 支持即选即穿').classes('text-xs text-stone-500')

            with ui.row().classes('items-center gap-3'):
                # 保存当前搭配为套装按键
                def open_save_suit_modal():
                    if not worn_items:
                        ui.notify("当前未穿着任何单品，请先试穿服装后再保存为套装", color="warning")
                        return

                    with ui.dialog() as dialog, ui.card().classes('p-6 rounded-3xl w-96 gap-4 border border-stone-200 shadow-2xl'):
                        ui.label('✨ 保存为精选套装').classes('font-serif text-lg font-bold text-stone-900')
                        ui.label(f"将打包当前已穿的 {len(worn_items)} 件单品").classes('text-xs text-stone-500')
                        suit_name_inp = ui.input(label='套装名称 (如: 法式早秋漫步套装)').classes('w-full text-xs')
                        suit_desc_inp = ui.input(label='搭配心法与场合').classes('w-full text-xs')

                        with ui.row().classes('w-full justify-end gap-2 mt-4'):
                            ui.button('取消', on_click=dialog.close).classes('text-stone-500').props('flat no-caps')
                            def confirm_save_suit():
                                res = wardrobe_service.save_custom_suit(
                                    suit_name=suit_name_inp.value or "私享精选套装",
                                    description=suit_desc_inp.value or ""
                                )
                                if res.get("success"):
                                    ui.notify(f"成功保存新套装「{res['suit']['name']}」！", color='positive')
                                    dialog.close()
                                    on_refresh()
                                else:
                                    ui.notify(res.get("error", "保存失败"), color="negative")

                            ui.button('保存套装', on_click=confirm_save_suit).classes(
                                'bg-amber-700 text-white rounded-full px-5 py-1.5 text-xs font-bold'
                            ).props('flat no-caps')
                    dialog.open()

                ui.button(
                    '✨ 保存当前搭配为套装',
                    on_click=open_save_suit_modal
                ).classes(
                    'bg-amber-50 text-amber-800 border border-amber-200 rounded-full px-4 py-2 text-xs font-medium hover:bg-amber-100 transition-all'
                ).props('flat no-caps')

                # 导入单品模态弹窗 (真机落盘)
                def open_import_modal():
                    uploaded_file_info = {"bytes": None, "name": ""}

                    with ui.dialog() as dialog, ui.card().classes('p-6 rounded-3xl w-[420px] gap-4 border border-stone-200 shadow-2xl'):
                        ui.label('＋ 录入私享新单品').classes('font-serif text-lg font-bold text-stone-900')
                        name_inp = ui.input(label='服装名称 (如: 羊绒双面呢大衣)').classes('w-full text-xs')
                        cat_sel = ui.select(
                            [c for c in categories if c not in ['全部', '套装']],
                            value='上衣',
                            label='服装类别'
                        ).classes('w-full text-xs')
                        tag_inp = ui.input(label='标签 (以空格分隔，如: 极简 通勤 羊绒)').classes('w-full text-xs')
                        desc_inp = ui.input(label='版型与材质描述').classes('w-full text-xs')

                        # 文件上传控件
                        ui.label('服装实物图片上传 (JPG / PNG / WebP)').classes('text-[11px] text-stone-500 font-medium')
                        def handle_upload(e: events.UploadEventArguments):
                            uploaded_file_info["bytes"] = e.content.read()
                            uploaded_file_info["name"] = e.name
                            ui.notify(f"图片「{e.name}」已暂存，点击确认即可落盘", color="info")

                        ui.upload(
                            on_upload=handle_upload,
                            max_files=1,
                            auto_upload=True
                        ).props('accept=".jpg,.jpeg,.png,.webp" flat bordered').classes('w-full')

                        with ui.row().classes('w-full justify-end gap-2 mt-4'):
                            ui.button('取消', on_click=dialog.close).classes('text-stone-500').props('flat no-caps')
                            def save_new():
                                if not name_inp.value:
                                    ui.notify('请输入服装名称', color='warning')
                                    return
                                tags = tag_inp.value.split() if tag_inp.value else ["私服", "新录入"]
                                
                                if uploaded_file_info["bytes"]:
                                    wardrobe_service.save_uploaded_garment(
                                        name=name_inp.value,
                                        category=cat_sel.value,
                                        tags=tags,
                                        description=desc_inp.value or "",
                                        file_bytes=uploaded_file_info["bytes"],
                                        original_filename=uploaded_file_info["name"]
                                    )
                                else:
                                    # 如果没有上传实物图，使用经典样张
                                    wardrobe_service.add_item({
                                        "id": f"item_{int(time.time())}",
                                        "name": name_inp.value,
                                        "category": cat_sel.value,
                                        "image_url": "/wardrobe_assets/garment_1787663872_c1853075.jpg",
                                        "tags": tags,
                                        "description": desc_inp.value or "高定数字试衣单品",
                                        "created_at": int(time.time())
                                    })
                                ui.notify(f"成功将「{name_inp.value}」收录进数字衣橱！", color='positive')
                                dialog.close()
                                on_refresh()

                            ui.button('确认入橱', on_click=save_new).classes(
                                'bg-stone-900 text-white rounded-full px-5 py-1.5 text-xs font-bold'
                            ).props('flat no-caps')
                    dialog.open()

                ui.button(
                    '＋ 录入新单品',
                    on_click=open_import_modal
                ).classes(
                    'bg-stone-900 text-white rounded-full px-5 py-2 text-xs font-bold hover:bg-stone-800 transition-all shadow-sm'
                ).props('flat no-caps')

        # 筛选与排序控制条
        with ui.row().classes('w-full justify-between items-center bg-stone-100/70 p-3 rounded-2xl border border-stone-200/60'):
            # 分类药丸
            with ui.row().classes('gap-1.5 items-center flex-wrap'):
                for cat in categories:
                    btn_variant = 'bg-stone-900 text-white' if view_state["category"] == cat else 'bg-transparent text-stone-600 hover:text-stone-900'
                    def choose_cat(c=cat):
                        view_state["category"] = c
                        grid_container.refresh()
                    ui.button(cat, on_click=choose_cat).classes(
                        f'rounded-full px-3.5 py-1 text-xs font-medium transition-all {btn_variant}'
                    ).props('flat no-caps')

            # 搜索与排序
            with ui.row().classes('items-center gap-3'):
                ui.input(
                    placeholder='搜索单品名称/风格标签...',
                    on_change=lambda e: (view_state.update({"search": e.value or ""}), grid_container.refresh())
                ).props('dense outlined rounded').classes('w-56 text-xs bg-white')

                ui.select(
                    ['默认排序', '最新添加', '已穿优先', '名称 A-Z'],
                    value='默认排序',
                    on_change=lambda e: (view_state.update({"sort_by": e.value or "默认排序"}), grid_container.refresh())
                ).props('dense outlined rounded').classes('w-32 text-xs bg-white')

        # 核心网格容器
        @ui.refreshable
        def grid_container():
            items = wardrobe_service.list_items(
                category=view_state["category"],
                search_query=view_state["search"],
                sort_by=view_state["sort_by"]
            )
            worn_set = {item.get('id') for item in wardrobe_service.get_worn_items().values() if item}

            if not items:
                with ui.column().classes('w-full py-16 items-center justify-center text-center gap-2'):
                    ui.label('🔍').classes('text-4xl text-stone-300')
                    ui.label('未找到符合条件的服装单品').classes('text-stone-600 font-medium text-sm')
                    ui.label('尝试切换其他类别，或点击上方「＋ 录入新单品」').classes('text-xs text-stone-400')
                return

            with ui.element('div').classes('grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6 w-full'):
                for garment in items:
                    g_id = garment.get('id', '')
                    g_name = garment.get('name', '未命名')
                    g_cat = garment.get('category', '单品')
                    g_img = garment.get('image_url', '')
                    g_tags = garment.get('tags', [])
                    is_worn = (g_id in worn_set)

                    card_class = 'garment-card relative group' + (' worn' if is_worn else '')
                    with ui.element('div').classes(card_class):
                        # 单品删除按钮 (防误触二次确认)
                        def open_delete_confirm(gid=g_id, gname=g_name):
                            with ui.dialog() as del_dialog, ui.card().classes('p-6 rounded-3xl w-80 gap-3 border border-stone-200 shadow-2xl'):
                                ui.label('🗑️ 确认移出衣橱？').classes('font-serif text-base font-bold text-stone-900')
                                ui.label(f'确定要将「{gname}」从数字衣橱中彻底删除吗？此操作无法撤销。').classes('text-xs text-stone-600 leading-relaxed')
                                with ui.row().classes('w-full justify-end gap-2 mt-3'):
                                    ui.button('取消', on_click=del_dialog.close).classes('text-stone-500').props('flat no-caps')
                                    def confirm_delete():
                                        wardrobe_service.remove_item(gid)
                                        ui.notify(f"已移出单品「{gname}」", color="info")
                                        del_dialog.close()
                                        grid_container.refresh()
                                        on_refresh()
                                    ui.button('确认删除', on_click=confirm_delete).classes('bg-red-600 text-white rounded-full px-4 py-1 text-xs').props('flat no-caps')
                            del_dialog.open()

                        # 悬浮微型删除按键 (右上角)
                        ui.button(
                            '✕',
                            on_click=open_delete_confirm
                        ).classes(
                            'absolute top-2 right-2 w-6 h-6 rounded-full bg-stone-900/60 hover:bg-red-600 text-white text-[10px] z-10 opacity-0 group-hover:opacity-100 transition-opacity'
                        ).props('flat round no-caps')

                        # 点击卡片区域触发试穿
                        with ui.element('div').classes('w-full cursor-pointer').on(
                            'click', lambda _, gid=g_id: [on_toggle_wear(gid), grid_container.refresh()]
                        ):
                            with ui.element('div').classes('garment-thumb-wrap'):
                                if g_img:
                                    ui.image(g_img).classes('garment-thumb')
                                else:
                                    with ui.element('div').classes('w-full h-full flex items-center justify-center bg-stone-100 text-stone-400 text-3xl'):
                                        ui.label('👗')

                                if is_worn:
                                    with ui.element('div').classes('garment-badge-worn'):
                                        ui.label('✓ 试穿中')

                            with ui.element('div').classes('garment-info-box'):
                                ui.label(g_name).classes('garment-name text-sm')
                                with ui.row().classes('justify-between items-center w-full mt-1'):
                                    ui.label(g_cat).classes('garment-cat text-[11px]')
                                    if g_tags:
                                        ui.label(f"#{g_tags[0]}").classes('text-[10px] text-stone-400 font-sans')

                                # 状态按钮指示
                                btn_label = '✓ 点击脱下' if is_worn else '点击试穿'
                                btn_class = 'w-full mt-2 py-1 text-xs rounded-full ' + (
                                    'bg-amber-100 text-amber-900 font-bold' if is_worn else 'bg-stone-100 text-stone-600 group-hover:bg-stone-900 group-hover:text-white transition-all'
                                )
                                ui.button(btn_label).classes(btn_class).props('flat no-caps')

        grid_container()
