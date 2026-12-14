"""
FitVision 2.0 - 引擎与 MCP 配置视图 (Settings View)
职责：
1. 换装引擎选择 (Decart Lucy / Vidu S2 / 本地 Mock)；
2. API Key 与环境配置在线持久化 (.env 文件读写)；
3. 一键实时连通性测速与网络延迟监控 (Ping & Latency)；
4. 运行成本与安全防烧钱急停门禁设置；
5. MCP Server 工具状态检查。
"""

import os
from typing import Callable, Dict, Any
from nicegui import ui
from src.services.provider_service import ProviderService

def render_settings_view(
    provider_service: ProviderService,
    active_provider: str,
    on_change_provider: Callable[[str], None]
):
    providers = provider_service.get_providers_status()

    with ui.column().classes('max-w-4xl mx-auto w-full px-8 py-8 gap-8'):
        with ui.column().classes('gap-1'):
            ui.label('引擎中枢与安全防线 (Spec Hub)').classes('font-serif text-2xl font-bold text-stone-900')
            ui.label('管理多底层换装模型通信契约与单次会话急停门禁').classes('text-xs text-stone-500')

        # 1. 换装引擎选择卡片
        with ui.card().classes('w-full p-6 rounded-3xl bg-white border border-stone-200/80 shadow-xs flex flex-col gap-4'):
            with ui.row().classes('justify-between items-center border-b border-stone-100 pb-3'):
                with ui.column().classes('gap-0.5'):
                    ui.label('实时换装引擎选型').classes('font-bold text-stone-900 text-sm')
                    ui.label('统一屏蔽底层通信差异，支持热换装 (.setImage) 不断流').classes('text-xs text-stone-400')
                ui.badge(f'{len(providers)}个适配保留 · 云端未验收', color='stone-8').classes('text-xs px-2.5 py-0.5 rounded-full')

            for p_id, p_info in providers.items():
                is_selected = (active_provider == p_id)
                border_col = 'border-stone-900 bg-stone-50/80 shadow-xs' if is_selected else 'border-stone-200 hover:border-stone-400 bg-white'
                with ui.row().classes(
                    f'w-full p-4 rounded-2xl border {border_col} justify-between items-center transition-all cursor-pointer'
                ).on('click', lambda _, pid=p_id: on_change_provider(pid)):
                    with ui.row().classes('items-center gap-3'):
                        # 优雅的高奢单选圈指示器（彻底解决原生 Quasar radio 内部多选冒泡bug）
                        if is_selected:
                            with ui.element('div').classes('w-5 h-5 rounded-full border-2 border-stone-900 flex items-center justify-center'):
                                ui.element('div').classes('w-2.5 h-2.5 rounded-full bg-stone-900')
                        else:
                            ui.element('div').classes('w-5 h-5 rounded-full border-2 border-stone-300')

                        with ui.column().classes('gap-0.5'):
                            ui.label(p_info['name']).classes('font-bold text-xs text-stone-900')
                            ui.label(f"传输协议: {p_info['type'].upper()} | 目标模型: {p_info['model']}").classes('text-[11px] text-stone-400')

                    with ui.row().classes('items-center gap-2'):
                        st_text = ('🟡 已配置 · 真实链路未验收' if p_info['configured'] else '🟡 未配置Key') if p_id == 'decart_lucy' else '暂不可用 · 适配保留'
                        ui.label(st_text).classes('text-xs font-semibold text-stone-600')
                        if is_selected:
                            ui.badge('当前选择 · 未连接', color='stone-9').classes('text-[10px] px-2 py-0.5 rounded-full font-bold')

        # 2. 实时连通性与网络测速卡片 (Ping & Latency)
        with ui.card().classes('w-full p-6 rounded-3xl bg-white border border-stone-200/80 shadow-xs flex flex-col gap-4'):
            with ui.row().classes('justify-between items-center border-b border-stone-100 pb-3'):
                with ui.column().classes('gap-0.5'):
                    ui.label('📡 实时连通性与网络延迟测速 (Ping Diagnostic)').classes('font-bold text-stone-900 text-sm')
                    ui.label('向远端换装网关发起毫秒级握手测试，检测网络健康度').classes('text-xs text-stone-400')

            ping_results: Dict[str, Any] = {}

            @ui.refreshable
            def ping_table():
                with ui.row().classes('w-full justify-between items-center gap-4'):
                    for pid, pinfo in providers.items():
                        res = ping_results.get(pid)
                        latency_str = f"{res['latency_ms']} ms" if res else "未测速"
                        badge_col = "emerald-8" if (res and res.get("ok")) else ("amber-8" if res else "stone-4")
                        with ui.element('div').classes('flex-1 p-3 rounded-2xl bg-stone-50 border border-stone-100 text-center flex flex-col gap-1'):
                            ui.label(pinfo['name'].split()[0]).classes('font-bold text-xs text-stone-900')
                            ui.badge(latency_str, color=badge_col).classes('text-xs font-bold py-0.5 px-2 self-center rounded-full')
                            if res:
                                ui.label(res.get('message', '')).classes('text-[10px] text-stone-500 truncate')

            ping_table()

            async def run_ping():
                ui.notify("正在向各 Provider 发起测速请求...", color="info")
                for pid in providers:
                    ping_results[pid] = provider_service.ping_provider(pid)
                    ping_table.refresh()
                ui.notify("测速完成！", color="positive")

            ui.button('📡 发起一键连通性测速', on_click=run_ping).classes(
                'w-full py-2 bg-stone-100 hover:bg-stone-200 text-stone-800 text-xs font-bold rounded-2xl transition-all'
            ).props('flat no-caps')

        # 3. 密钥配置与环境变量管理 (在线持久化到 .env)
        with ui.card().classes('w-full p-6 rounded-3xl bg-white border border-stone-200/80 shadow-xs flex flex-col gap-4'):
            with ui.row().classes('justify-between items-center border-b border-stone-100 pb-3'):
                with ui.column().classes('gap-0.5'):
                    ui.label('🔑 API 凭证与端点配置 (在线持久化)').classes('font-bold text-stone-900 text-sm')
                    ui.label('修改后点击保存，将永久写入工作区 .env 并同步生效').classes('text-xs text-stone-400')

            decart_inp = ui.input(
                label='DECART_API_KEY (Decart Lucy 密钥)',
                value="",
                password=True,
                password_toggle_button=True
            ).classes('w-full text-xs')

            vidu_inp = ui.input(
                label='VIDU_API_KEY (生数科技 Vidu 密钥)',
                value="",
                password=True,
                password_toggle_button=True
            ).classes('w-full text-xs')

            llm_inp = ui.input(
                label='LLM_API_KEY (DeepSeek / OpenAI 造型师对话密钥)',
                value="",
                password=True,
                password_toggle_button=True
            ).classes('w-full text-xs')

            ui.label('密钥不回显。留空保留现有配置；仅填写需要替换的密钥。').classes('text-xs text-stone-500')

            with ui.row().classes('w-full gap-4'):
                llm_base_inp = ui.input(
                    label='LLM_API_BASE (端点地址)',
                    value=os.getenv("LLM_API_BASE", "https://api.deepseek.com/v1")
                ).classes('flex-1 text-xs')
                llm_model_inp = ui.input(
                    label='LLM_MODEL (模型名称)',
                    value=os.getenv("LLM_MODEL", "deepseek-chat")
                ).classes('w-44 text-xs')

            def save_config():
                keys = {
                    "LLM_API_BASE": llm_base_inp.value.strip(),
                    "LLM_MODEL": llm_model_inp.value.strip()
                }
                for key, field in [("DECART_API_KEY", decart_inp), ("VIDU_API_KEY", vidu_inp), ("LLM_API_KEY", llm_inp)]:
                    if field.value.strip():
                        keys[key] = field.value.strip()
                ok = provider_service.save_env_keys(keys)
                for field in (decart_inp, vidu_inp, llm_inp):
                    field.set_value("")
                if ok:
                    ui.notify("配置已成功持久化并写入 .env 文件！", color="positive")
                else:
                    ui.notify("配置保存失败，请检查文件写入权限", color="negative")

            ui.button('💾 保存配置并写入环境变量', on_click=save_config).classes(
                'w-full py-2.5 bg-stone-900 text-white text-xs font-bold rounded-2xl hover:bg-stone-800 transition-all shadow-sm'
            ).props('flat no-caps')

        # 4. 安全防烧钱急停门禁
        with ui.card().classes('w-full p-6 rounded-3xl bg-white border border-stone-200/80 shadow-xs flex flex-col gap-4'):
            with ui.row().classes('justify-between items-center border-b border-stone-100 pb-3'):
                with ui.column().classes('gap-0.5'):
                    ui.label('🛡️ 运行成本与安全急停门禁 (Safety Quota)').classes('font-bold text-stone-900 text-sm')
                    ui.label('本地保护不能替代服务商的停止与费用确认').classes('text-xs text-stone-400')
                ui.badge('云端停止待实测', color='amber-8').classes('text-xs px-2.5 py-0.5 rounded-full')

            with ui.column().classes('gap-3 text-xs text-stone-600 leading-relaxed'):
                with ui.row().classes('items-center gap-2'):
                    ui.label('⏱️ 5分钟绝对超时急停：').classes('font-bold text-stone-900')
                    ui.label('300 秒后申请断开；失败时保留未确认状态。短期凭证另申请服务端时长约束。')

                with ui.row().classes('items-center gap-2'):
                    ui.label('👤 离人防空跑检测：').classes('font-bold text-stone-900')
                    ui.label('触发时申请停止云端连接，不自动恢复计费；人体检测及节费效果仍待独立验证。')

                with ui.row().classes('items-center gap-2'):
                    ui.label('🚪 页面卸载强制清理：').classes('font-bold text-stone-900')
                    ui.label('页面退出或隐藏时尝试清理；网络或页面退出可能中断操作，不能保证远端已停费。')
