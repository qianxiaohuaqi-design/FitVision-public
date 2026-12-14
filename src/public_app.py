"""Opt-in public V9 entry point, intended for one process behind a trusted HTTPS proxy."""
import base64
import os
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI

from src.api.platform import install_platform
from src.application import Application


def create_public_app(data_root: Path, origin: str, master_key: bytes, *, external_enabled=False, hosted_keys=None):
    parsed = urlsplit(origin)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
            or parsed.path or parsed.query or parsed.fragment or origin != f"https://{parsed.netloc.lower()}"
            or ".." in parsed.hostname):
        raise ValueError("FITVISION_PUBLIC_ORIGIN must be an exact HTTPS origin without a path")
    parsed.port
    if not isinstance(master_key, bytes) or len(master_key) != 32:
        raise ValueError("FITVISION_PUBLIC_MASTER_KEY must decode to 32 bytes")
    root = data_root.resolve()
    repo = Path(__file__).resolve().parents[1]
    if root.is_relative_to(repo) or repo.is_relative_to(root):
        raise ValueError("Public data must use a separate directory outside the source tree")
    root.mkdir(parents=True, exist_ok=True)
    hosted = None
    if hosted_keys is not None:
        from src.services.membership import Membership
        if not (root / "memberships.sqlite3").is_file() and any(root.iterdir()):
            raise ValueError("Hosted service requires its own empty data directory")
        hosted = Membership(root, hosted_keys)
    elif (root / "memberships.sqlite3").exists():
        raise ValueError("Hosted data cannot be used in personal key mode")
    app = FastAPI(title="FitVision Studio", docs_url=None, redoc_url=None, openapi_url=None)
    context = Application(root, public_origin=origin, public_key=master_key, external_enabled=external_enabled)
    context.hosted = hosted
    install_platform(app, context)
    return app


def main():
    import uvicorn

    try:
        root = Path(os.environ["FITVISION_PUBLIC_DATA_DIR"])
        if not root.is_absolute():
            raise ValueError("FITVISION_PUBLIC_DATA_DIR must be absolute")
        key = base64.b64decode(os.environ["FITVISION_PUBLIC_MASTER_KEY"], altchars=b"-_", validate=True)
        hosted = None
        if os.environ.get("FITVISION_HOSTED") == "1":
            hosted = (os.environ["FITVISION_HOSTED_VIDU_KEY"], os.environ["FITVISION_HOSTED_MODEL_KEY"])
        app = create_public_app(root, os.environ["FITVISION_PUBLIC_ORIGIN"], key, hosted_keys=hosted,
                                external_enabled=os.environ.get("FITVISION_PUBLIC_EXTERNAL", "0") == "1")
        port = int(os.environ.get("FITVISION_PUBLIC_PORT", "8081"))
        if not 1 <= port <= 65535:
            raise ValueError("FITVISION_PUBLIC_PORT is outside the port range")
    except KeyError as exc:
        raise SystemExit(f"Missing required public setting {exc.args[0]}") from None
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    uvicorn.run(app, host="127.0.0.1", port=port, workers=1, proxy_headers=True,
                forwarded_allow_ips="127.0.0.1", ws_max_size=2 * 1024 * 1024, ws_max_queue=4)


if __name__ == "__main__":
    main()
