@echo off
rem Regression Studio 起動スクリプト (Windows)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22以上が必要です。 https://nodejs.org からインストールしてください。
  pause
  exit /b 1
)
if not exist node_modules\electron (
  echo 初回起動: 依存パッケージをインストールしています...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo npm install に失敗しました。
    pause
    exit /b 1
  )
)
call npm start
