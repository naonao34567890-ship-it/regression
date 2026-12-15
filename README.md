# Regression Studio

Excelライクな操作性を持つ、汎用特徴量設計・数式演算・多項式回帰・結果予測統合アプリケーション。
Electron (Windows優先) + 内蔵SQLite (`node:sqlite`) + 依存ゼロの数式エンジン/回帰エンジン。

## 主な機能

- Excelライクなスプレッドシート入力 (列=サンプル、行=特徴量、目的変数が最上行)
- 特徴量の種類: 二値 / 連続値 / 数式派生
- 特徴量ごとの多項式次数 (1〜) と解析対象ON/OFF
- Excel風数式 (`=Feature1*Feature2^2` など) による派生特徴量、DAG自動再計算、循環参照検出
- 加法多項式回帰モデル (Householder QR最小二乗、ランク不足・条件数・多重共線性・過学習の警告、Ridgeオプション、k-fold交差検証)
- Min-Max正規化 (学習パラメータを保存し予測時に再利用、検証分割内でのみ計算=情報漏洩なし)
- 学習結果画面 (R², RMSE, MAE, 係数, 条件数, 自由度, 予測vs実測/残差/係数チャート)
- 予測画面 (外挿警告つき)
- SQLiteによる永続保存 + 自動保存、世代別バックアップ、JSON/CSV/Excel(xlsx) 入出力
- 全面ダークテーマ

## 起動方法 (Windows)

```bat
start.bat
```

または:

```bat
npm install
npm start
```

(初回のみ `npm install` でElectronを取得します。Node.js 22以上が必要です)

## テスト

```bat
npm test
```

## データ保存場所

- データベース: `%APPDATA%/regression-studio/regression-studio.db` (Electron `userData`)
- バックアップ: `%APPDATA%/regression-studio/backups/`

## 構成

```
main.js            Electronメインプロセス (ウィンドウ/IPC)
preload.js         安全なAPIブリッジ (contextBridge)
src/core/          数式パーサー・評価・DAG・正規化・回帰・統計・予測 (Electron非依存)
src/db/            SQLiteスキーマ・マイグレーション・リポジトリ
src/ipc/           IPCハンドラ
src/io/            CSV / XLSX(最小zip+xml) 入出力
renderer/          ダークテーマUI (バニラJSスプレッドシート + Canvasチャート)
tests/             node:test による単体/数値検証テスト
```
