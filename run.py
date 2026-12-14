"""
FitVision 2.0 Launcher
"""
import sys
from pathlib import Path

# Add project root directory to sys.path
ROOT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT_DIR))

from src.main import start_app

if __name__ in {"__main__", "__mp_main__"}:
    start_app()
