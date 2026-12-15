#!/usr/bin/env bash
# Regression Studio 起動スクリプト (macOS / Linux)
cd "$(dirname "$0")"
if ! command -v node >/dev/null; then
  echo "Node.js 22以上が必要です。 https://nodejs.org からインストールしてください。"
  exit 1
fi
if [ ! -d node_modules/electron ]; then
  echo "初回起動: 依存パッケージをインストールしています..."
  npm install --no-audit --no-fund || exit 1
fi
npm start
