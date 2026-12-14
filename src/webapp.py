"""Separate ASGI application factory for API/browser tests and the optional studio entry."""
from pathlib import Path
from fastapi import FastAPI
from src.api.platform import install_platform
from src.application import Application


def create_app(data_root: Path, *, external_enabled: bool = False, local_vault=False):
    app = FastAPI(title="FitVision local API", docs_url=None, redoc_url=None)
    context = Application(data_root, external_enabled=external_enabled, local_vault=local_vault)
    install_platform(app, context)
    return app
