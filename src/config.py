"""
FitVision 2.0 - 全局配置中心 (Configuration Center)
"""

import os
from multiprocessing import current_process
from pathlib import Path
from src.environment import load_env

# 根路径定义
SRC_DIR = Path(__file__).resolve().parent
WORK_DIR = SRC_DIR.parent
load_env(WORK_DIR / ".env")
DATA_DIR = WORK_DIR / "data"
STATIC_DIR = SRC_DIR / "static"
ASSETS_DIR = DATA_DIR / "wardrobe_assets"

# 确保必要目录存在
os.makedirs(DATA_DIR, exist_ok=True)
os.makedirs(ASSETS_DIR, exist_ok=True)
os.makedirs(STATIC_DIR / "css", exist_ok=True)
os.makedirs(STATIC_DIR / "js", exist_ok=True)

# 基础数据文件
WARDROBE_JSON_PATH = DATA_DIR / "wardrobe.json"
SETTINGS_JSON_PATH = DATA_DIR / "settings.json"

# 网络与服务配置
HOST = os.getenv("FITVISION_HOST", "127.0.0.1")

def find_available_port(preferred: int = 8080, fallback_range=range(8081, 8095)) -> int:
    import socket
    env_port = os.getenv("FITVISION_PORT")
    explicit = None
    if env_port:
        try:
            requested = int(env_port)
            if 1 <= requested <= 65535:
                explicit = requested
        except ValueError:
            pass
        if explicit is None:
            raise ValueError("FITVISION_PORT 必须是 1–65535 的整数")
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex((HOST, explicit)) == 0:
                raise RuntimeError("指定端口已有实例占用；请先识别实例，不要自动终止进程")
        return explicit
    # 检查 preferred 端口
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        if s.connect_ex((HOST, preferred)) != 0:
            return preferred
    for p in fallback_range:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex((HOST, p)) != 0:
                return p
    raise RuntimeError("没有可用的 FitVision 端口；请检查已有实例，不要自动终止进程")

# NiceGUI's reload worker inherits a socket already bound by the supervisor.
_inherited_port = os.environ.get("NICEGUI_PORT") if current_process().name != "MainProcess" else None
PORT = int(_inherited_port) if _inherited_port is not None else find_available_port()

# 模型与服务商环境变量
DECART_API_KEY = os.getenv("DECART_API_KEY", "")
VIDU_API_KEY = os.getenv("VIDU_API_KEY", "")
DEEPSEEK_API_KEY = os.getenv("DEEPSEEK_API_KEY", "")

# 设计系统默认代币
THEME_COLOR_BG = "#FDFBF7"
THEME_COLOR_PRIMARY = "#18181B"
THEME_COLOR_SURFACE = "#FFFFFF"
THEME_COLOR_ACCENT = "#D97706"
