# FitVision 2.0

FitVision 是一款面向 Windows 的本地数字衣橱应用，可以整理衣物、保存搭配、规划穿搭和管理不同账号的衣橱。可选的穿搭建议、图片试穿与实时视频试衣需要相应服务商的账号和密钥。

本分支提供可独立启动的源码快照。首次使用时创建自己的本地账号，应用从空白衣橱和通用穿搭助手开始。页面入口为 /studio/，旧版 NiceGUI 页面保留在 /legacy/。

## 安装和启动

使用 Windows x64 和 Python 3.11。在一个全新目录中打开 PowerShell，执行以下命令。

~~~powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-lock.txt
.\.venv\Scripts\python.exe -B run.py
~~~

浏览器访问终端打印的本机地址，首选端口为 8080。首次使用选择「注册新账号」，注册后可登录管理自己的衣橱。相同数据目录请只运行一个实例。需要关闭开发热重载时，在启动前执行 $env:FITVISION_RELOAD="0"。

- requirements.txt 列出直接依赖，requirements-lock.txt 固定 Windows 版依赖版本。
- 仅在使用可选的本地 MCP 工具时额外安装 requirements-mcp.txt。
- 启动FitVision2.0.bat 使用当前 PATH 中的 Python 和本机 Chrome。如采用上面的虚拟环境，可直接用命令行启动。

## 可选功能

默认监听 127.0.0.1，外部模型调用默认关闭。使用付费服务前，请先了解对应供应商的计费和数据处理方式。需要使用外部能力时，在当前终端设置 $env:FITVISION_ALLOW_EXTERNAL="1" 后启动，在应用设置中填入自己的服务凭据。各项服务还需要相应的功能授权。不要将真实密钥、个人资料或本地配置提交到仓库。

多件衣物自动分区依赖 MediaPipe Tasks Vision 0.10.14 和 Pose Landmarker Lite。未安装时可以手动调整参考框。需要自动识别时，可以从 npm 和 Google 模型存储下载固定版本，脚本会校验下载包以及全部六个运行文件的 SHA-256。

~~~powershell
.\.venv\Scripts\python.exe -B tools\prepare_pose.py --download
.\.venv\Scripts\python.exe -B tools\prepare_pose.py --check
~~~

已有完整的 mediapipe 资源目录时，可以将 --download 替换为 --from-dir "资源目录" 离线安装。已有不同版本文件时脚本会停止，避免覆盖本地修改。第三方组件及模型遵循各自的许可条款。

## 离线自测

~~~powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-test.txt
.\.venv\Scripts\python.exe -B -m unittest discover -s tests -v
~~~

测试使用临时本地账号，覆盖注册、衣橱与角色访问、退出、重新登录和默认对话状态。测试关闭外部调用。摄像头、付费试衣、模型实际返回效果和公开部署需另行验证。

## 快照范围

包含 Python 服务、工作室前端、旧版界面、本地启动器、依赖清单及基础测试。没有附带真实账号、服务密钥、环境配置、数据库、用户图片、个人角色设定、对话、日记、备份、内部文档、开发测试样本和构建产物。姿态识别的第三方运行文件按需安装。程序运行后会在本机生成 data/，请单独保管，并避免将个人数据和运行目录纳入版本控制。
