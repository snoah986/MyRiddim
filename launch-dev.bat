@echo off
title Launching MyRiddim
cd /d "C:\Users\Admin\Downloads\ytm-player-devin"
start "MyRiddim Backend" cmd /k "python backend/app.py"
start "MyRiddim Frontend" cmd /k "npm run dev"
timeout /t 3 /nobreak >nul
start http://localhost:5193
exit
