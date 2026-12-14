"""
FitVision 2.0 - 使用说明与开发手册视图 (Guide View)
包含：
1. 快速上手与单窗口启动
2. 全球主流虚拟换装 (VTON) API 获取地址与选型指引 (Decart / Vidu / FAL.ai / 可灵 / 阿里云)
3. 界面配置与环境变量写入指引
4. 核心功能操作手册
5. 附录：标准 MCP Server 协议契约规范 (供后续 AI 宿主与开发查阅)
"""

from nicegui import ui

def render_guide_view():
    with ui.column().classes('max-w-4xl mx-auto w-full px-8 py-8 gap-8 pb-20'):
        # 页面标题
        with ui.column().classes('gap-1'):
            ui.label('📖 FitVision 2.0 使用说明与配置手册').classes('font-serif text-2xl font-bold text-stone-900')
            ui.label('涵盖系统极简启动、多云端换装 API 申请渠道、核心操作指南与后续 MCP 协议标准').classes('text-xs text-stone-500')

        # 1. 极简一键启动
        with ui.card().classes('w-full p-6 rounded-3xl bg-white border border-stone-200/80 shadow-xs flex flex-col gap-3'):
            with ui.row().classes('items-center gap-2 border-b border-stone-100 pb-2'):
                ui.label('🚀 极简单窗口一键启动').classes('font-bold text-stone-900 text-sm')
                ui.badge('单进程合一', color='emerald-8').classes('text-xs px-2 py-0.5 rounded-full')
            with ui.column().classes('gap-2 text-xs text-stone-600 leading-relaxed'):
                ui.markdown('''
- 双击项目根目录中的 启动FitVision2.0.bat。
- **单窗口优势**：NiceGUI 前端与 FastAPI 后端已彻底融合为单一服务进程，**只会弹出一个黑窗口**，绝无多余后台弹窗。
- **自动打开**：启动后 2 秒内会自动在你的默认浏览器中打开 **`http://127.0.0.1:8080/`**。
- **干净退出**：直接关闭黑窗口或按 `Ctrl + C`，整个服务即刻退出，不留僵尸进程。
                ''')

        # 2. 全球主流虚拟换装 (VTON) API 获取地址与横向评测
        with ui.card().classes('w-full p-6 rounded-3xl bg-white border border-stone-200/80 shadow-xs flex flex-col gap-4'):
            with ui.row().classes('items-center justify-between border-b border-stone-100 pb-2'):
                with ui.column().classes('gap-0.5'):
                    ui.label('🌐 主流实时/近实时虚拟换装 API 汇总与申请渠道').classes('font-bold text-stone-900 text-sm')
                    ui.label('点击下方链接可直达各厂商官方开放平台申请 API Key').classes('text-xs text-stone-400')
                ui.badge('5大商业方案', color='stone-8').classes('text-xs px-2.5 py-0.5 rounded-full')

            apis = [
                {
                    "name": "Decart Lucy (实时 WebRTC 换装)",
                    "type": "WebRTC 双向长连接",
                    "speed": "毫秒级 (实时流)",
                    "desc": "基于 WebRTC 双向推流，支持不停流连续热换装 (.setImage)，专为实时镜面设计，延迟极低。",
                    "portal": "https://platform.decart.ai/",
                    "key_url": "https://platform.decart.ai/settings/api-keys",
                    "docs": "https://docs.decart.ai/",
                    "demo": "https://platform.decart.ai/",
                    "tag": "系统已原生集成"
                },
                {
                    "name": "生数科技 Vidu S2 (国内高画质)",
                    "type": "Stream / HTTP",
                    "speed": "高保真极速流",
                    "desc": "国内头部多模态视觉生成，国内网络低延迟直连，服装材质质感与褶皱光影还原极其逼真。",
                    "portal": "https://platform.vidu.cn/",
                    "key_url": "https://platform.vidu.cn/console/api-key",
                    "docs": "https://docs.vidu.cn/",
                    "demo": "https://www.vidu.cn/",
                    "tag": "系统已原生集成"
                },
                {
                    "name": "FAL.ai (IDM-VTON / FASHN / CatVTON)",
                    "type": "Serverless API",
                    "speed": "准实时 (2~4秒)",
                    "desc": "海外最主流的高性能 AI 推理平台，托管了业界最佳开源换装模型 IDM-VTON 及商业级 FASHN API。",
                    "portal": "https://fal.ai/",
                    "key_url": "https://fal.ai/dashboard/keys",
                    "docs": "https://fal.ai/models/fal-ai/idm-vton",
                    "demo": "https://huggingface.co/spaces/yisol/IDM-VTON",
                    "tag": "海外生态标杆"
                },
                {
                    "name": "快手可灵 Kling AI (Kolors Virtual Try-On)",
                    "type": "HTTP API",
                    "speed": "高画质单帧/视频",
                    "desc": "快手可灵大模型开放平台，提供人像服饰迁移与视频换装接口，中文支持与亚洲人体模特适配度高。",
                    "portal": "https://klingai.com/",
                    "key_url": "https://open.kuaishou.com/",
                    "docs": "https://klingai.com/api",
                    "demo": "https://huggingface.co/spaces/Kwai-Kolors/Kolors-Virtual-Try-On",
                    "tag": "国内大厂"
                },
                {
                    "name": "阿里云百炼 (通义万相 / OutfitAnyone)",
                    "type": "企业级 SDK / HTTP",
                    "speed": "秒级商用",
                    "desc": "阿里百炼大模型服务平台，提供电商同款虚拟模特服饰上身与区域替换接口，稳定度高。",
                    "portal": "https://bailian.console.aliyun.com/",
                    "key_url": "https://bailian.console.aliyun.com/?apiKey=1",
                    "docs": "https://help.aliyun.com/document_detail/2712534.html",
                    "demo": "https://huggingface.co/spaces/HumanAIGuest/OutfitAnyone",
                    "tag": "电商级稳定"
                }
            ]

            for item in apis:
                with ui.element('div').classes('p-4 rounded-2xl bg-stone-50/80 border border-stone-200/70 flex flex-col gap-2'):
                    with ui.row().classes('justify-between items-center'):
                        with ui.row().classes('items-center gap-2'):
                            ui.label(item['name']).classes('font-bold text-xs text-stone-900')
                            ui.badge(item['tag'], color='amber-8' if '原生' in item['tag'] else 'stone-6').classes('text-[10px] px-2 py-0.2 rounded-full')
                        ui.label(f"传输: {item['type']} | 速度: {item['speed']}").classes('text-[11px] text-stone-400')

                    ui.label(item['desc']).classes('text-xs text-stone-600')

                    with ui.row().classes('items-center gap-3 pt-1 border-t border-stone-200/50'):
                        ui.link('🧪 在线试用 Demo', item['demo'], new_tab=True).classes('text-xs font-bold text-emerald-700 hover:text-emerald-900 underline')
                        ui.link('🔗 官网首页', item['portal'], new_tab=True).classes('text-xs font-semibold text-stone-700 hover:text-stone-900 underline')
                        ui.link('🔑 申请 API Key', item['key_url'], new_tab=True).classes('text-xs font-bold text-amber-700 hover:text-amber-900 underline')
                        ui.link('📚 技术文档', item['docs'], new_tab=True).classes('text-xs text-stone-500 hover:text-stone-700 underline')

        # 3. 核心功能操作指南
        with ui.card().classes('w-full p-6 rounded-3xl bg-white border border-stone-200/80 shadow-xs flex flex-col gap-3'):
            with ui.row().classes('items-center gap-2 border-b border-stone-100 pb-2'):
                ui.label('✨ 核心功能操作手册').classes('font-bold text-stone-900 text-sm')
            with ui.column().classes('gap-2 text-xs text-stone-600 leading-relaxed'):
                ui.markdown('''
- **🪞 试衣大厅**：6:4 黄金平视视口。左侧立身镜负责人物呈现，右侧买手衣架双列陈列，点击衣服卡片即选即穿；
- **📸 一键快照**：镜底控制舱点击【快照】，Canvas 会以超高清帧截取当前试穿画面，自动打上高奢 Atelier 水印并下载 JPEG；
- **🛍️ 数字衣橱**：点击右上角【＋ 导入单品】上传图片，图片真正保存至本地磁盘 `work/data/wardrobe_assets/` 并持久化记录；
- AI 造型师可以根据已选单品提供穿搭建议。
- **🖥️ 全屏沉浸魔镜**：点击右上角【🖥️ 沉浸魔镜】独占全屏，鼠标静止 3 秒后底部控制舱自动淡出隐形。
                ''')

        # 4. 附录：MCP Server 规范（供后续开发查阅）
        with ui.card().classes('w-full p-6 rounded-3xl bg-stone-50 border border-dashed border-stone-300 shadow-xs flex flex-col gap-3'):
            with ui.row().classes('items-center justify-between border-b border-stone-200 pb-2'):
                with ui.row().classes('items-center gap-2'):
                    ui.label('🤖 附录：标准 MCP Server 协议契约规范').classes('font-bold text-stone-800 text-xs')
                    ui.badge('供后续 AI 宿主接入', color='stone-6').classes('text-[10px] px-2 py-0.2 rounded-full')
                ui.label('已从日常用户界面分离').classes('text-[11px] text-stone-400')

            ui.label('后续开发 P6 阶段将以此标准对外暴露 stdio / SSE 接口，供外部 Claude Desktop、AIRI 或自定义 Agent 远程调度衣橱：').classes('text-xs text-stone-500')

            tools = [
                ("list_wardrobe", "列出衣橱内所有服装单品、分类标签与当前穿搭状态"),
                ("get_garment", "根据 ID 查询单件服饰的高清图片文件路径、设计风格与材质"),
                ("start_try_on", "启动摄像头推流并将指定服装送入实时换装管线"),
                ("switch_garment", "在保持视频长连接不断流的情况下，无感热切换单品"),
                ("stop_try_on", "断开换装长连接并安全释放摄像头资源")
            ]
            for t_name, t_desc in tools:
                with ui.row().classes('items-center gap-3 text-xs'):
                    ui.badge(t_name, color='stone-8').classes('font-mono text-[11px] px-2 py-0.5 rounded-lg')
                    ui.label(t_desc).classes('text-stone-600')
