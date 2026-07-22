// 間取り図画像のAI読み取り（Claude Vision API）
// ブラウザから直接 Anthropic API を呼び出す（APIキーはlocalStorageのみに保存）
import { nextId } from './state.js';

const MODEL = 'claude-opus-4-8';

// 構造化出力スキーマ（部屋とドア・窓のみ抽出。家具は対象外）
const LAYOUT_SCHEMA = {
  type: 'object',
  properties: {
    rooms: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '部屋名（LDK/洋室/和室/玄関/浴室/トイレ/洗面所/廊下 など図の表記に従う）' },
          x: { type: 'integer', description: '左上X座標 (mm)' },
          y: { type: 'integer', description: '左上Y座標 (mm)' },
          w: { type: 'integer', description: '幅 (mm)' },
          h: { type: 'integer', description: '奥行 (mm)' },
        },
        required: ['name', 'x', 'y', 'w', 'h'],
        additionalProperties: false,
      },
    },
    openings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['door', 'window'] },
          x: { type: 'integer', description: '開口部中心のX座標 (mm)。部屋の辺上に置く' },
          y: { type: 'integer', description: '開口部中心のY座標 (mm)。部屋の辺上に置く' },
          orient: { type: 'string', enum: ['h', 'v'], description: 'h=水平な壁の上, v=垂直な壁の上' },
          width: { type: 'integer', description: '開口部の幅 (mm)' },
        },
        required: ['type', 'x', 'y', 'orient', 'width'],
        additionalProperties: false,
      },
    },
  },
  required: ['rooms', 'openings'],
  additionalProperties: false,
};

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

// Gemini用のresponseSchema（同じ構造をGeminiのスキーマ形式で表現）
// config.local.js で明示的な実体名に変更可能。latest別名は世代交代するため使わない。
const geminiModel = () => {
  const configured = window.MADORI_GEMINI_MODEL;
  return !configured || configured === 'gemini-flash-latest'
    ? 'gemini-2.5-flash'
    : configured;
};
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

let sdkPromise = null;
function loadSdk() {
  if (!sdkPromise) {
    sdkPromise = import('https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk/+esm');
  }
  return sdkPromise;
}

// ---- キー不要のサーバー中継（server.js / Render） ---------------------------
// 同一オリジンの /api/recognize、または window.MADORI_API_ENDPOINT で指定した外部URLを使う
const apiBase = () => (window.MADORI_API_ENDPOINT || '').replace(/\/$/, '');

let serverInfoPromise = null;
export function detectServer() {
  if (!serverInfoPromise) {
    serverInfoPromise = fetch(apiBase() + '/api/health', { signal: AbortSignal.timeout(4000) })
      .then(r => (r.ok ? r.json() : null))
      .then(j => (j && j.ok && j.keyConfigured ? j : null))
      .catch(() => null);
  }
  return serverInfoPromise;
}

async function callServer(imageData, onStatus, signal) {
  onStatus('AIが間取り図を解析中…');
  const resp = await fetch(apiBase() + '/api/recognize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: imageData, mimeType: 'image/png' }),
    signal,
  });
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    try { msg = (await resp.json()).error || msg; } catch { /* ignore */ }
    const err = new Error(msg);
    err.status = resp.status;
    throw err;
  }
  return resp.json();
}

// 画像を縮小してbase64化（長辺2000pxまで・PNG）
async function fileToBase64Png(file, maxDim = 2000) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/png').split(',')[1];
}

export async function recognizeFloorplan(file, { engine = 'claude', apiKey, signal }, onStatus = () => {}) {
  onStatus('画像を準備中…');
  const imageData = await fileToBase64Png(file);
  const data = engine === 'server' ? await callServer(imageData, onStatus, signal)
    : engine === 'gemini' ? await callGemini(imageData, apiKey, onStatus, signal)
    : await callClaude(imageData, apiKey, onStatus, signal);
  return toLayout(data);
}

async function callClaude(imageData, apiKey, onStatus, signal) {
  onStatus('SDKを読み込み中…');
  const { default: Anthropic } = await loadSdk();
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  onStatus('Claude が間取り図を解析中…');
  const response = await client.messages.create({
    model: MODEL,
    max_tokens: 16000,
    thinking: { type: 'adaptive' },
    output_config: { format: { type: 'json_schema', schema: LAYOUT_SCHEMA } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: imageData } },
        { type: 'text', text: PROMPT },
      ],
    }],
  }, { signal });

  if (response.stop_reason === 'refusal') {
    throw new Error('AIがこの画像の解析を拒否しました。別の画像でお試しください。');
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error('出力が長すぎて途中で切れました。もう一度お試しください。');
  }

  const textBlock = response.content.find(b => b.type === 'text');
  if (!textBlock) throw new Error('AIの応答にテキストが含まれていません。');
  return JSON.parse(textBlock.text);
}

async function callGemini(imageData, apiKey, onStatus, signal) {
  onStatus(`Gemini(${geminiModel()}) が間取り図を解析中…`);
  const resp = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel()}:generateContent`,
    {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{
          parts: [
            { inline_data: { mime_type: 'image/png', data: imageData } },
            { text: PROMPT },
          ],
        }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: GEMINI_SCHEMA,
        },
      }),
    });

  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    try { msg = (await resp.json()).error?.message || msg; } catch { /* ignore */ }
    const err = new Error(msg);
    err.status = resp.status;
    throw err;
  }

  const json = await resp.json();
  const cand = json.candidates && json.candidates[0];
  if (!cand || !cand.content) {
    throw new Error('Geminiが応答を返しませんでした。別の画像でお試しください。');
  }
  const text = (cand.content.parts || []).map(p => p.text || '').join('');
  if (!text) throw new Error('Geminiの応答が空でした。もう一度お試しください。');
  return JSON.parse(text);
}

// AIの出力をアプリのレイアウト形式に変換（スナップ・ID付与・ドアの既定値）
const snap = v => Math.round(v / 50) * 50;

function toLayout(data) {
  const rooms = (data.rooms || [])
    .filter(r => r.w >= 400 && r.h >= 400)
    .map(r => ({
      id: nextId(),
      name: String(r.name || '部屋').slice(0, 20),
      x: snap(r.x), y: snap(r.y),
      w: Math.max(900, snap(r.w)), h: Math.max(900, snap(r.h)),
    }));

  const openings = (data.openings || [])
    .filter(o => o.width >= 300 && o.width <= 4000)
    .map(o => ({
      id: nextId(),
      type: o.type === 'window' ? 'window' : 'door',
      x: snap(o.x), y: snap(o.y),
      orient: o.orient === 'v' ? 'v' : 'h',
      width: snap(o.width),
      swing: 1, hinge: 0,
    }));

  // 開口部を最寄りの部屋エッジに吸着させる（AIの座標ずれ補正）
  for (const o of openings) {
    let best = null;
    for (const r of rooms) {
      const edges = o.orient === 'h'
        ? [{ line: r.y, lo: r.x, hi: r.x + r.w, axis: 'y' }, { line: r.y + r.h, lo: r.x, hi: r.x + r.w, axis: 'y' }]
        : [{ line: r.x, lo: r.y, hi: r.y + r.h, axis: 'x' }, { line: r.x + r.w, lo: r.y, hi: r.y + r.h, axis: 'x' }];
      for (const e of edges) {
        const along = o.orient === 'h' ? o.x : o.y;
        if (along < e.lo - 200 || along > e.hi + 200) continue;
        const d = Math.abs((o.orient === 'h' ? o.y : o.x) - e.line);
        if (!best || d < best.d) best = { d, e };
      }
    }
    if (best && best.d <= 500) {
      if (o.orient === 'h') o.y = best.e.line;
      else o.x = best.e.line;
    }
  }

  if (!rooms.length) throw new Error('部屋を検出できませんでした。より鮮明な間取り図でお試しください。');
  return { rooms, openings };
}
