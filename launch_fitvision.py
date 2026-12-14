"""Windows entry point for the local V9 service and its direct Chrome window."""

import json
import msvcrt
import os
import shutil
import socket
import subprocess
import sys
import time
from hashlib import sha256
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.request import HTTPCookieProcessor, ProxyHandler, build_opener

from src.environment import read_env


ROOT = Path(__file__).resolve().parent


def local_url(port):
    return f"http://127.0.0.1:{port}"


def is_listening(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as connection:
        connection.settimeout(0.3)
        return connection.connect_ex(("127.0.0.1", port)) == 0


def is_our_service(port):
    client = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
    try:
        with client.open(local_url(port) + "/api/v2/bootstrap", timeout=1) as response:
            if json.load(response)["data"]["api_version"] != 2:
                return False
        with client.open(local_url(port) + "/api/v2/system", timeout=1) as response:
            system = json.load(response)["data"]
        return (system["name"] == "FitVision 2.0"
                and Path(system["data_directory"]).resolve() == (ROOT / "data").resolve())
    except (OSError, ValueError, KeyError, TypeError):
        return False


def chrome_path():
    for variable in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
        directory = os.environ.get(variable)
        if directory:
            candidate = Path(directory) / "Google" / "Chrome" / "Application" / "chrome.exe"
            if candidate.is_file():
                return str(candidate)
    return shutil.which("chrome.exe")


def open_studio(chrome, profile, port):
    url = local_url(port) + "/studio/index.html"
    provider_keys = {"DECART_API_KEY", "VIDU_API_KEY", "LLM_API_KEY", "DEEPSEEK_API_KEY"}
    browser_environment = {key: value for key, value in os.environ.items() if key.upper() not in provider_keys}
    subprocess.Popen([chrome, f"--user-data-dir={profile}", "--no-proxy-server",
                      "--no-first-run", "--no-default-browser-check", f"--app={url}"],
                     env=browser_environment)
    print(f"已请求打开 FitVision 专用直连窗口 · {url}", flush=True)


def wait_for_service(process, port):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("FitVision 服务在就绪前退出，请检查终端中的启动错误。")
        if is_listening(port) and is_our_service(port):
            return
        time.sleep(0.25)
    raise RuntimeError("FitVision 尚未就绪。请等服务就绪后再双击启动入口，打开专用直连窗口。")


def launch():
    settings = read_env(ROOT / ".env")
    port_text = os.environ.get("FITVISION_PORT", settings.get("FITVISION_PORT")) or "8080"
    if len(port_text) > 5 or not port_text.isascii() or not port_text.isdecimal() or not 1 <= int(port_text) <= 65535:
        raise RuntimeError("FITVISION_PORT 必须是 1–65535 的整数。")
    preferred = int(port_text)
    chrome = chrome_path()
    if chrome is None:
        raise RuntimeError("找不到 Google Chrome。请先安装 Chrome，或运行 python run.py 仅启动服务。")

    workspace = sha256(os.fsencode(str(ROOT).casefold())).hexdigest()[:16]
    local = Path(os.environ["LOCALAPPDATA"]) / "FitVision" / workspace
    local.mkdir(parents=True, exist_ok=True)
    profile = local / "DirectChrome"
    last_port_file = local / "last-port"
    with (local / "startup.lock").open("a+b") as lock:
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            raise RuntimeError("另一个 FitVision 启动窗口正在等待服务就绪，请稍后再打开。") from error
        last_port = None
        if last_port_file.is_file():
            value = last_port_file.read_text(encoding="ascii", errors="replace").strip()
            if len(value) <= 5 and value.isdecimal() and 1 <= int(value) <= 65535:
                last_port = int(value)
        ports = dict.fromkeys((preferred, last_port, *range(8080, 8095)))
        for port in ports:
            if port is not None and is_listening(port) and is_our_service(port):
                last_port_file.write_text(str(port), encoding="ascii")
                print("已复用本项目正在运行的 FitVision 服务。", flush=True)
                open_studio(chrome, profile, port)
                return 0
        for port in dict.fromkeys((preferred, last_port)):
            if port is not None and is_listening(port):
                raise RuntimeError(f"端口 {port} 已有监听，尚未识别为本项目服务。请等服务就绪后重试，或检查端口归属。")
        if os.environ.get("FITVISION_HOST", settings.get("FITVISION_HOST", "127.0.0.1")) != "127.0.0.1":
            raise RuntimeError("一键直连启动使用 127.0.0.1，请检查 FITVISION_HOST。")
        environment = os.environ.copy()
        environment["FITVISION_PORT"] = str(preferred)
        last_port_file.write_text(str(preferred), encoding="ascii")
        process = subprocess.Popen([sys.executable, "-B", "run.py"], cwd=ROOT, env=environment)
        try:
            wait_for_service(process, preferred)
            open_studio(chrome, profile, preferred)
        except RuntimeError as error:
            if process.poll() is not None:
                raise
            print(error, flush=True)
    try:
        return process.wait()
    except KeyboardInterrupt:
        # Both processes are in the same foreground console and receive Ctrl+C.
        return process.wait()


if __name__ == "__main__":
    try:
        raise SystemExit(launch())
    except (OSError, RuntimeError) as error:
        print(f"FitVision 启动失败 · {error}", file=sys.stderr)
        raise SystemExit(1) from None
