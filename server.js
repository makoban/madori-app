// 間取りシミュレーター 一体型サーバー（静的配信 + Gemini読み取りプロキシ）
//
// APIキーをサーバー側に置くことで、利用者はキー入力なしでAI読み取りを使えます。
//
// ローカル起動:  node server.js
//   キーは環境変数 GEMINI_API_KEY、なければ config.local.js の gemini: '...' を使用
// Render (Web Service):
//   Build Command: （空でOK / npm install）
//   Start Command: node server.js
//   Environment:   GEMINI_API_KEY = AIza...（必須）
//                  GEMINI_MODEL   = gemini-2.5-flash（任意）
//                  RATE_MAX       = 1時間あたりのIP毎回数上限（任意・既定20）

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8932;
const PINNED_GEMINI_MODEL = 'gemini-2.5-flash';
const configuredModel = (process.env.GEMINI_MODEL || '').trim();
// `gemini-flash-latest` はGoogle側で中身が世代交代するため、旧設定が残っていても固定名に読み替える。
const MODEL = !configuredModel || configuredModel === 'gemini-flash-latest'
  ? PINNED_GEMINI_MODEL
  : configuredModel;
const RATE_MAX = parseInt(process.env.RATE_MAX || '20', 10);
const ROOT = __dirname;

function loadApiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  try {
    const txt = fs.readFileSync(path.join(ROOT, 'config.local.js'), 'utf8');
    const m = txt.match(/gemini:\s*['"]([^'"]+)['"]/);
    if (m && m[1]) return m[1].trim();
  } catch { /* config.local.js なし */ }
  return '';
}
const API_KEY = loadApiKey();

// ※ js/ai-import.js の PROMPT / GEMINI_SCHEMA と内容を揃えること
const PROMPT = `この住宅の間取り図を解析して、部屋・ドア・窓を抽出してください。

座標系: mm単位・左上原点・x右+・y下+。座標は50mm単位に丸めること。

日本の間取りの読み方の目安:
- 1帖(畳)≈1.62㎡。「6帖」等の表記があれば部屋サイズの最重要の根拠にする
- 壁芯グリッドは910mm(半間)が基本。部屋の辺は910の倍数になることが多い
- 廊下幅≈780〜910mm、ドア≈780mm、引き戸・掃き出し窓≈1650mm、浴室≈1620×1620mm

抽出ルール:
- rooms: 各部屋を軸平行の矩形で表す。L字型の部屋は複数の矩形に分割してよい（同名で可）
- 隣接する部屋同士は辺がぴったり一致するように座標を揃える（壁は境界線に自動生成される）
- openings: 開き戸・引き戸・折れ戸はすべて door。窓は window。中心座標は必ずいずれかの部屋の辺上に置く
- バルコニーは部屋として含めない。収納・クローゼットは含めてよい
- 図から読み取れない寸法は上記の目安から推定する`;

const GEMINI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    rooms: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          x: { type: 'INTEGER' }, y: { type: 'INTEGER' },
          w: { type: 'INTEGER' }, h: { type: 'INTEGER' },
        },
        required: ['name', 'x', 'y', 'w', 'h'],
      },
    },
    openings: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          type: { type: 'STRING', enum: ['door', 'window'] },
          x: { type: 'INTEGER' }, y: { type: 'INTEGER' },
          orient: { type: 'STRING', enum: ['h', 'v'] },
          width: { type: 'INTEGER' },
        },
        required: ['type', 'x', 'y', 'orient', 'width'],
      },
    },
  },
  required: ['rooms', 'openings'],
};

// ---- 簡易レート制限（IPごと・1時間窓） -----------------------------------
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 3600_000);
  if (arr.length >= RATE_MAX) { hits.set(ip, arr); return true; }
  arr.push(now);
  hits.set(ip, arr);
  return false;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function sendJson(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...CORS });
  res.end(JSON.stringify(body));
}

// ---- /api/recognize --------------------------------------------------------
function handleRecognize(req, res) {
  if (!API_KEY) return sendJson(res, 500, { error: 'サーバーにGEMINI_API_KEYが設定されていません' });
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
  if (rateLimited(ip)) return sendJson(res, 429, { error: 'サーバーの利用上限に達しました。1時間ほど待ってから再試行してください。' });

  let body = '';
  let size = 0;
  req.on('data', chunk => {
    size += chunk.length;
    if (size > 9_000_000) { sendJson(res, 413, { error: '画像が大きすぎます' }); req.destroy(); return; }
    body += chunk;
  });
  req.on('end', async () => {
    try {
      const { image, mimeType } = JSON.parse(body || '{}');
      if (!image || !/^image\/(png|jpeg|webp)$/.test(mimeType || '')) {
        return sendJson(res, 400, { error: 'image(base64) と mimeType が必要です' });
      }
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': API_KEY },
          body: JSON.stringify({
            contents: [{
              parts: [
                { inline_data: { mime_type: mimeType, data: image } },
                { text: PROMPT },
              ],
            }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseSchema: GEMINI_SCHEMA,
            },
          }),
        });
      if (!r.ok) {
        let msg = `Gemini APIエラー (HTTP ${r.status})`;
        try { msg = (await r.json()).error?.message || msg; } catch { /* ignore */ }
        return sendJson(res, r.status === 429 ? 429 : 502, { error: msg });
      }
      const j = await r.json();
      const cand = j.candidates && j.candidates[0];
      const text = ((cand && cand.content && cand.content.parts) || []).map(p => p.text || '').join('');
      if (!text) return sendJson(res, 502, { error: 'Geminiの応答が空でした。もう一度お試しください。' });
      sendJson(res, 200, JSON.parse(text));
    } catch (e) {
      sendJson(res, 500, { error: String((e && e.message) || e) });
    }
  });
}

// ---- 静的ファイル配信 --------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.md': 'text/plain; charset=utf-8', '.py': 'text/plain; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  let p = decodeURIComponent(pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT) || path.basename(file) === 'config.local.js') {
    // サーバー経由のときはキー入りconfigを配信しない（キーはサーバー側だけが使う）
    res.writeHead(404, CORS); return res.end('Not Found');
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, CORS); return res.end('Not Found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', ...CORS });
    res.end(data);
  });
}

http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, keyConfigured: !!API_KEY, model: MODEL });
  }
  if (pathname === '/api/recognize' && req.method === 'POST') {
    return handleRecognize(req, res);
  }
  serveStatic(req, res, pathname);
}).listen(PORT, () => {
  console.log(`間取りシミュレーター: http://localhost:${PORT}`);
  console.log(`  モデル: ${MODEL} / APIキー: ${API_KEY ? '設定済み' : '未設定（/api/recognize は使えません）'}`);
});
