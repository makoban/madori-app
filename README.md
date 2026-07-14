# 間取りシミュレーター

住宅の間取りを2Dで編集し、家具・家電を実寸で配置して、3Dで見た目を確認できるアプリです。
動線の幅や家具まわりのスペース不足を自動でチェックします。

## 起動方法

### おすすめ: 一体型サーバー（AI読み取りがキー入力なしで使える）

```bash
cd madori-app
node server.js
# ブラウザで http://localhost:8932 を開く
```

APIキーは環境変数 `GEMINI_API_KEY`、なければ `config.local.js` の `gemini: '...'` から読み込まれます。
このモードでは、**間取り図画像を開くだけで自動でAI読み取りが始まります**（利用者のキー入力は不要）。

### 静的サーバーのみ（AI読み取りは各自キー入力）

```bash
cd madori-app
python3 -m http.server 8931
# ブラウザで http://localhost:8931 を開く
```

（ES Modules を使っているため、`index.html` を直接ダブルクリックでは動きません。必ずローカルサーバー経由で開いてください）

## Renderで公開する（キー入力なしの公開版）

1. Render ダッシュボード → **New → Web Service** → GitHubリポジトリ `makoban/madori-app` を接続
2. 設定:
   - Runtime: **Node**
   - Build Command: 空欄のまま（または `npm install`）
   - Start Command: `node server.js`
3. **Environment** タブで環境変数を追加: `GEMINI_API_KEY` = あなたのGeminiキー
4. デプロイ完了後のURL（例 `https://madori-app.onrender.com`）にアクセスすると、
   誰でも**キー入力なし**で間取り図のAI読み取りが使えます

※ 公開URLを知っている人は誰でもあなたのGemini枠を消費できます。
   サーバー側でIPごと1時間20回のレート制限をかけています（環境変数 `RATE_MAX` で変更可）。

## 間取り図画像の読み取り

実際の間取り図（不動産チラシの写真・スクリーンショットなど）から取り込めます。

1. 左パネルの「📷 間取り図画像を開く」で画像を選ぶと、下絵として半透明表示されます
2. **AIで自動読み取り**: AIエンジンを選んで「🤖 AIで自動読み取り」ボタンを押すと、
   画像から部屋・ドア・窓を抽出して自動配置します。
   帖数表記（「6帖」など）がある図面ほど精度が上がります。結果は目安なので下絵と重ねて修正してください
   - **Claude** (claude-opus-4-8): 高精度。APIキーは [console.anthropic.com](https://console.anthropic.com) で取得（有料）
   - **Gemini** (gemini-2.5-flash): 無料枠あり。APIキーは [aistudio.google.com](https://aistudio.google.com) の「Get API key」で取得
   - キーはこのブラウザのlocalStorageにのみ保存されます（外部送信は各AI社のAPIのみ）
   - **キーの自動読み込み**: `config.local.js.example` をコピーして `config.local.js` を作り、
     キーを記入しておくと入力ダイアログなしで使えます（このファイルはコミット禁止・.gitignore済み）
3. **手でなぞる場合**: 「📏 スケール」で下絵上の2点をクリック→実距離(mm)を入力して縮尺を合わせ、
   「部屋」ツールで上からなぞって描きます（「✋ 画像移動」で位置調整、透明度スライダーで見やすく）

`test_madori.png` はお試し用のサンプル間取り図です。

## 使い方

1. **テンプレート**（ワンルーム / 1LDK）を選ぶか、「部屋」ツールでドラッグして部屋を描く
2. 「ドア」「窓」ツールで壁をクリックして開口部を追加
3. 左パレットから家具・家電（実寸の目安入り）をクリックで追加し、ドラッグで配置
   - `R` キー: 90°回転（ドア選択中は開き勝手の反転）
   - `Delete`: 削除
   - ホイール: ズーム / 右ドラッグ: パン
4. 右パネルに**分析結果**が自動表示（番号クリックでその場所へジャンプ）
5. 「3Dビュー」タブで立体表示（ドラッグで回転、ホイールでズーム）

## 分析でチェックしている項目

| 項目 | 基準の目安 |
|---|---|
| ドア間の通路の最狭部 | 550mm未満=通れない / 700mm未満=狭い / 780mm=廊下の標準 |
| 冷蔵庫・キッチン前のスペース | 900mm |
| 洗濯機・収納棚前のスペース | 600mm |
| 椅子を引くスペース | 500mm |
| ベッド脇の通路 | 片側300mm以上 |
| テレビの視聴距離 | 画面高さ×3 |
| ドアの開閉範囲・窓ふさぎ・家具の重なり/壁への食い込み | ― |

数値は一般的な目安です。実際の設計では建築士にご確認ください。

## Blenderへの取り込み

1. アプリの「JSON書き出し」で `layout.json` を保存
2. Blender の **Scripting** タブで `blender/import_layout.py` を開く
3. スクリプト冒頭の `LAYOUT_PATH` を `layout.json` の保存場所に書き換えて実行（Alt+P）
4. 「Madori」コレクションに壁・床・窓ガラス・家具が実寸(1unit=1m)で生成されます

## データ形式 (layout.json)

- `rooms`: `{name, x, y, w, h}` — 左上基準の矩形 (mm)
- `openings`: `{type: door|window, x, y, orient: h|v, width, swing, hinge}` — 壁上の開口部
- `furniture`: `{key, cx, cy, rot}` — 中心座標と回転(0/90/180/270)。寸法はカタログ参照

## ファイル構成

- `index.html` / `style.css` — UI
- `js/catalog.js` — 家具・家電の実寸カタログ
- `js/state.js` — 状態管理・テンプレート・保存
- `js/geometry.js` — 壁・開口部の幾何計算
- `js/editor2d.js` — 2Dエディタ（Canvas）
- `js/viewer3d.js` — 3Dビュー（three.js、CDN読み込み）
- `js/analysis.js` — 動線・スペース分析
- `blender/import_layout.py` — Blender取り込みスクリプト
