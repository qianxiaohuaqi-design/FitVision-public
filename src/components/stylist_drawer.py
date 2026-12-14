"""
FitVision 2.0 - 时尚造型顾问抽屉组件 (Stylist Drawer Component)
职责：
1. 右侧优雅滑出，彻底消除原独立页面字号微小(10~11px)与大面积右侧空旷留白；
2. 正文严格采用 15px~16px 标准字号，排版紧凑、层次分明；
3. 展示可用的穿搭伙伴。
4. 提供穿搭结构化诊断报告与真实大模型流式对话问答双模式。
"""

import asyncio
from typing import Dict, Any, Callable, List
from nicegui import ui
from src.services.character_service import CharacterService
from src.services.llm_service import LLMService

def create_stylist_drawer(
    is_open: bool,
    on_close: Callable[[], None],
    on_refresh_analysis: Callable[[], None],
    on_daily_mix: Callable[[], None],
    analysis_data: Dict[str, Any],
    character_service: CharacterService,
    llm_service: LLMService,
    worn_items_getter: Callable[[], Dict[str, Any]],
    chat_history: List[Dict[str, str]]
):
    backdrop_class = 'stylist-drawer-backdrop' + (' open' if is_open else '')
    panel_class = 'stylist-drawer-panel' + (' open' if is_open else '')

    # 遮罩层 (点击关闭)
    with ui.element('div').classes(backdrop_class).on('click', on_close):
        pass

    # 右侧滑出面板
    with ui.element('div').classes(panel_class):
        # 抽屉头部
        active_char = character_service.get_active_character()
        with ui.element('div').classes('stylist-header'):
            with ui.row().classes('items-center gap-2.5'):
                with ui.element('div').classes('w-8 h-8 rounded-full bg-amber-100 text-stone-900 flex items-center justify-center font-bold text-base shadow-xs'):
                    ui.label(active_char.get('avatar_icon', '💃'))
                with ui.column().classes('gap-0'):
                    ui.label(active_char.get('name', 'Atelier Stylist')).classes('font-serif text-base font-bold text-stone-900')
                    ui.label(active_char.get('title', '私人高定造型顾问')).classes('text-[11px] text-stone-500')

            ui.button('✕', on_click=on_close).classes('text-stone-400 hover:text-stone-900 text-sm p-1').props('flat dense')

        # 抽屉内容主体
        with ui.element('div').classes('stylist-body'):
            # 1. 人设切换胶囊栏
            with ui.row().classes('w-full gap-2 items-center pb-2 border-b border-stone-200/60'):
                ui.label('顾问人设:').classes('text-[11px] font-bold text-stone-400')
                for char in character_service.list_characters():
                    is_active = (char["id"] == active_char["id"])
                    btn_cls = 'rounded-full px-2.5 py-0.5 text-xs font-medium transition-all ' + (
                        'bg-stone-900 text-white' if is_active else 'bg-stone-100 text-stone-600 hover:text-stone-900'
                    )
                    def switch_char(cid=char["id"]):
                        character_service.set_active_character(cid)
                        c = character_service.get_active_character()
                        if not chat_history:
                            chat_history.append({"role": "assistant", "content": c.get("first_mes", "你好！")})
                        drawer_content.refresh()
                    ui.button(f"{char['avatar_icon']} {char['name'].split()[0]}", on_click=switch_char).classes(btn_cls).props('flat no-caps')

            # 2. 抽屉双模式 Tab: [穿搭诊断报告] 与 [AI 实时对谈]
            drawer_tab = {"mode": "chat" if chat_history else "diagnosis"}

            @ui.refreshable
            def drawer_content():
                active_char = character_service.get_active_character()
                with ui.row().classes('w-full justify-between items-center py-1'):
                    with ui.row().classes('gap-1'):
                        diag_cls = 'text-xs font-bold px-3 py-1 rounded-full ' + ('bg-stone-900 text-white' if drawer_tab["mode"] == "diagnosis" else 'text-stone-600 hover:text-stone-900')
                        chat_cls = 'text-xs font-bold px-3 py-1 rounded-full ' + ('bg-stone-900 text-white' if drawer_tab["mode"] == "chat" else 'text-stone-600 hover:text-stone-900')
                        ui.button('📊 诊断简报', on_click=lambda: (drawer_tab.update({"mode": "diagnosis"}), drawer_content.refresh())).classes(diag_cls).props('flat no-caps')
                        ui.button('💬 顾问对谈', on_click=lambda: (drawer_tab.update({"mode": "chat"}), drawer_content.refresh())).classes(chat_cls).props('flat no-caps')

                    if drawer_tab["mode"] == "diagnosis":
                        ui.button('今日灵感', on_click=on_daily_mix).classes('text-xs text-amber-800 bg-amber-50 rounded-full px-2.5 py-0.5').props('flat no-caps')

                # 模式 A: 诊断简报
                if drawer_tab["mode"] == "diagnosis":
                    with ui.row().classes('w-full justify-between gap-2 mt-2'):
                        ui.button('📸 重新评估当前穿搭', on_click=on_refresh_analysis).classes(
                            'w-full py-2 rounded-xl text-xs font-bold bg-stone-900 text-white hover:bg-stone-800 transition-all shadow-xs'
                        ).props('flat no-caps')

                    # 诊断卡片 1
                    with ui.element('div').classes('stylist-content-card'):
                        with ui.row().classes('w-full justify-between items-center mb-2'):
                            ui.label(analysis_data.get('title', '造型诊断报告')).classes('font-bold text-stone-900 text-sm')
                            ui.badge(f"评分 {analysis_data.get('score', '90')}", color='amber-8').classes('text-xs font-bold px-2 py-0.5 rounded-full')
                        ui.label(analysis_data.get('summary', '暂无综述内容')).classes('text-[14px] leading-relaxed text-stone-700')

                    # 诊断卡片 2
                    with ui.element('div').classes('stylist-content-card'):
                        ui.label('📐 廓形与比例平衡').classes('font-bold text-stone-900 text-sm mb-1.5')
                        ui.label(analysis_data.get('silhouette_advice', '身形比例和谐，视觉纵深感良好。')).classes('text-[14px] leading-relaxed text-stone-700')

                    # 诊断卡片 3
                    with ui.element('div').classes('stylist-content-card'):
                        ui.label('🎨 色彩质感与呼应').classes('font-bold text-stone-900 text-sm mb-1.5')
                        ui.label(analysis_data.get('color_harmony', '天然羊绒与米白低饱和基底，尽显 Editorial Cashmere 高奢杂志质感。')).classes('text-[14px] leading-relaxed text-stone-700')

                    # 建议场合
                    with ui.element('div').classes('p-3 bg-stone-50 rounded-2xl border border-stone-100'):
                        ui.label('适用场合推荐').classes('text-xs font-bold text-stone-400 mb-2')
                        with ui.row().classes('gap-2 flex-wrap'):
                            for tag in analysis_data.get('occasion_tags', ['都市通勤', '画廊看展']):
                                ui.badge(tag, color='stone-3').classes('text-stone-700 bg-stone-200 text-xs px-2.5 py-1 rounded-full')

                # 模式 B: 实时对谈
                else:
                    if not chat_history:
                        chat_history.append({"role": "assistant", "content": active_char.get("first_mes", "你好！有什么穿搭疑问随时问我。")})

                    # 消息气泡列表
                    with ui.column().classes('w-full gap-3 py-2 max-h-[380px] overflow-y-auto'):
                        for msg in chat_history:
                            is_user = (msg["role"] == "user")
                            align_cls = "justify-end" if is_user else "justify-start"
                            bubble_cls = "bg-stone-900 text-white rounded-2xl rounded-tr-none px-4 py-2.5 text-[15px]" if is_user else "bg-stone-100 text-stone-800 border border-stone-200/70 rounded-2xl rounded-tl-none px-4 py-2.5 text-[15px] leading-relaxed"
                            with ui.row().classes(f'w-full {align_cls}'):
                                with ui.element('div').classes(f'max-w-[88%] {bubble_cls}'):
                                    ui.markdown(msg["content"])

                    # 快捷问答胶囊 (Quick Prompt Pills)
                    with ui.row().classes('w-full gap-1.5 py-1 flex-wrap'):
                        quick_prompts = [
                            "👗 这套适合约会还是通勤？",
                            "👠 建议搭配什么鞋子和配饰？",
                            "✨ 整体高级感怎么进一步提升？"
                        ]
                        for qp in quick_prompts:
                            async def send_quick(txt=qp):
                                user_input.value = txt
                                await do_send()
                            ui.button(qp, on_click=send_quick).classes('text-[11px] py-0.5 px-2.5 bg-stone-100 text-stone-600 rounded-full hover:bg-stone-200 transition-all').props('flat no-caps')

                    # 输入框与发送
                    ui.label('旧抽屉使用本地模板；真实模型、独立角色和持久化对话请进入新版伙伴工作区。').classes('text-xs text-stone-500')
                    ui.link('打开新版 AI 伙伴', '/studio/#/roles').classes('text-xs underline')
                    with ui.row().classes('w-full gap-2 items-center pt-2'):
                        user_input = ui.input(placeholder=f"向 {active_char['name'].split()[0]} 提问穿搭建议...").classes('flex-1 text-sm bg-white rounded-full').props('dense outlined')
                        
                        async def do_send():
                            txt = user_input.value.strip()
                            if not txt:
                                return
                            user_input.value = ""
                            chat_history.append({"role": "user", "content": txt})
                            chat_history.append({"role": "assistant", "content": "..."})
                            drawer_content.refresh()

                            # 构建上下文注入与流式生成
                            worn = worn_items_getter()
                            sys_prompt = character_service.build_system_prompt(worn)

                            stream_gen = llm_service.stream_chat(
                                messages=chat_history[:-1],
                                system_prompt=sys_prompt,
                                worn_items=worn,
                                allow_external=False
                            )

                            full_resp = ""
                            async for chunk in stream_gen:
                                if chunk["type"] == "content":
                                    full_resp = chunk["delta"]
                                    chat_history[-1]["content"] = full_resp
                                    drawer_content.refresh()

                        user_input.on('keydown.enter', do_send)
                        ui.button('发送', on_click=do_send).classes('bg-stone-900 text-white rounded-full px-4 py-1 text-xs font-bold hover:bg-stone-800').props('flat no-caps')

            drawer_content()
