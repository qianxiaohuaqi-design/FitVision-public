@echo off
setlocal
chcp 65001 >nul
title FitVision 2.0 - 原 V9 直连启动

cd /d "%~dp0"

echo ========================================================
echo   FitVision 2.0 原 V9 启动中
echo   已运行时复用本机服务，并打开 Chrome 专用直连窗口
echo ========================================================
echo.

python -B launch_fitvision.py
if errorlevel 1 pause
