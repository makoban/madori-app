import { CATALOG, CATALOG_MAP } from './catalog.js';
import {
  state, nextId, footprint, serialize, deserialize, saveLocal, loadLocal,
  loadTemplate, TEMPLATES, deleteSelected, findRoom, findOpening, findFurniture,
} from './state.js';
import { analyze } from './analysis.js';
import { Editor2D } from './editor2d.js';
import { recognizeFloorplan, detectServer } from './ai-import.js';

const $ = sel => document.querySelector(sel);

// ---- 初期データ -----------------------------------------------------------
if (!loadLocal()) loadTemplate('ldk1');

// ---- 2Dエディタ -----------------------------------------------------------
const canvas2d = $('#canvas2d');
const editor = new Editor2D(canvas2d, {
  onChange: () => commit(),
  onSelect: () => renderInspector(),
  onToolReset: () => setTool('select'),
});

// ---- 履歴（元に戻す / やり直す） -------------------------------------------
const history = [];
let histIndex = -1;
const HIST_MAX = 50;

function pushHistory() {
  const snap = serialize();
  if (history[histIndex] === snap) return;
  history.splice(histIndex + 1); // やり直し側の枝を破棄
  history.push(snap);
  if (history.length > HIST_MAX) history.shift();
  histIndex = history.length - 1;
  updateUndoButtons();
}

function restoreHistory(i) {
  histIndex = i;
  deserialize(history[i]);
  renderInspector();
  editor.render();
  saveLocal();
  runAnalysis();
  updateUndoButtons();
}

function undo() { if (histIndex > 0) restoreHistory(histIndex - 1); }
function redo() { if (histIndex < history.length - 1) restoreHistory(histIndex + 1); }

function updateUndoButtons() {
  $('#btn-undo').disabled = histIndex <= 0;
  $('#btn-redo').disabled = histIndex >= history.length - 1;
}

// 変更の確定: 履歴に積む + 保存 + 再分析
function commit() {
  pushHistory();
  saveLocal();
  scheduleAnalysis();
}

$('#btn-undo').addEventListener('click', undo);
$('#btn-redo').addEventListener('click', redo);

// ---- 分析（変更後に自動実行、デバウンス付き） -------------------------------
let analysisTimer = null;
function scheduleAnalysis() {
  clearTimeout(analysisTimer);
  analysisTimer = setTimeout(runAnalysis, 350);
}
function runAnalysis() {
  state.analysis = analyze(state);
  renderWarnings();
  editor.render();
}

function renderWarnings() {
  const list = $('#warnings');
  list.innerHTML = '';
  const icons = { error: '⛔', warn: '⚠️', info: 'ℹ️', ok: '✅' };
  if (!state.analysis || !state.analysis.warnings.length) {
    list.innerHTML = '<li class="ok">問題は見つかりませんでした。</li>';
    return;
  }
  let n = 0;
  for (const w of state.analysis.warnings) {
    const li = document.createElement('li');
    li.className = w.sev;
    const num = (w.cx != null && w.sev !== 'ok') ? `<span class="badge ${w.sev}">${++n}</span>` : `<span class="badge plain">${icons[w.sev]}</span>`;
    li.innerHTML = `${num}<span>${w.msg}</span>`;
    if (w.cx != null) {
      li.style.cursor = 'pointer';
      li.title = 'クリックで場所を表示';
      li.addEventListener('click', () => {
        const rect = canvas2d.getBoundingClientRect();
        state.offsetX = rect.width / 2 - w.cx * state.scale;
        state.offsetY = rect.height / 2 - w.cy * state.scale;
        editor.render();
      });
    }
    list.appendChild(li);
  }
}

// ---- 家具パレット ----------------------------------------------------------
const palette = $('#palette-items');
for (const c of CATALOG) {
  const btn = document.createElement('button');
  btn.className = 'pal-item';
  btn.innerHTML = `
    <span class="pal-swatch" style="background:${c.color}"></span>
    <span class="pal-text">
      <span class="pal-label">${c.label}</span>
      <span class="pal-size">${c.w}×${c.d}×H${c.h}</span>
    </span>`;
  btn.addEventListener('click', () => {
    const rect = canvas2d.getBoundingClientRect();
    const [cx, cy] = editor.toWorld(rect.width / 2, rect.height / 2);
    const f = { id: nextId(), key: c.key, cx: Math.round(cx / 50) * 50, cy: Math.round(cy / 50) * 50, rot: 0 };
    state.furniture.push(f);
    state.selection = { type: 'furniture', id: f.id };
    setTool('select');
    renderInspector();
    editor.render();
    commit();
  });
  palette.appendChild(btn);
}

// ---- ツール ----------------------------------------------------------------
function setTool(t) {
  state.tool = t;
  document.querySelectorAll('.tool-btn').forEach(b => b.classList.toggle('active', b.dataset.tool === t));
  canvas2d.style.cursor = t === 'select' ? 'default' : 'crosshair';
}
document.querySelectorAll('.tool-btn').forEach(b =>
  b.addEventListener('click', () => setTool(b.dataset.tool)));
setTool('select');

// ---- 回転・削除 -------------------------------------------------------------
function rotateSelected() {
  if (state.selection?.type === 'furniture') {
    const f = findFurniture(state.selection.id);
    if (f) { f.rot = (f.rot + 90) % 360; editor.render(); renderInspector(); commit(); }
  } else if (state.selection?.type === 'opening') {
    const o = findOpening(state.selection.id);
    if (o) { o.swing = -o.swing; editor.render(); commit(); }
  }
}
function removeSelected() {
  if (deleteSelected()) { renderInspector(); editor.render(); commit(); }
}

window.addEventListener('keydown', e => {
  if (!$('#ai-overlay').hidden) return; // AI解析中は操作禁止
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z')) {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'y') { e.preventDefault(); redo(); return; }
  if (e.key === 'r' || e.key === 'R') rotateSelected();
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeSelected(); }
  if (e.key === 'Escape') { state.selection = null; setTool('select'); renderInspector(); editor.render(); }
});

// ---- インスペクタ ------------------------------------------------------------
function renderInspector() {
  const el = $('#inspector-body');
  const s = state.selection;
  if (!s) { el.innerHTML = '<p class="muted">オブジェクトをクリックすると詳細が表示されます。</p>'; return; }

  if (s.type === 'furniture') {
    const f = findFurniture(s.id);
    if (!f) { el.innerHTML = ''; return; }
    const c = CATALOG_MAP[f.key];
    el.innerHTML = `
      <h3>${c.label}</h3>
      <p class="muted">幅${c.w} × 奥行${c.d} × 高さ${c.h} mm</p>
      <p class="muted">回転: ${f.rot}°${c.front ? '（▲印が正面）' : ''}</p>
      <div class="btn-row">
        <button id="ins-rot">↻ 回転 (R)</button>
        <button id="ins-del" class="danger">削除 (Del)</button>
      </div>`;
    $('#ins-rot').addEventListener('click', rotateSelected);
    $('#ins-del').addEventListener('click', removeSelected);
  } else if (s.type === 'room') {
    const r = findRoom(s.id);
    if (!r) { el.innerHTML = ''; return; }
    const tatami = (r.w * r.h / 1e6 / 1.62).toFixed(1);
    el.innerHTML = `
      <h3>部屋</h3>
      <label>名前 <input id="ins-name" value="${r.name}"></label>
      <label>幅(mm) <input id="ins-w" type="number" step="50" value="${r.w}"></label>
      <label>奥行(mm) <input id="ins-h" type="number" step="50" value="${r.h}"></label>
      <p class="muted">${(r.w / 1000).toFixed(2)} × ${(r.h / 1000).toFixed(2)} m ＝ 約${tatami}畳</p>
      <div class="btn-row"><button id="ins-del" class="danger">削除 (Del)</button></div>`;
    $('#ins-name').addEventListener('input', e => { r.name = e.target.value; editor.render(); saveLocal(); });
    $('#ins-name').addEventListener('change', () => commit());
    $('#ins-w').addEventListener('change', e => { r.w = Math.max(900, +e.target.value || r.w); editor.render(); commit(); });
    $('#ins-h').addEventListener('change', e => { r.h = Math.max(900, +e.target.value || r.h); editor.render(); commit(); });
    $('#ins-del').addEventListener('click', removeSelected);
  } else if (s.type === 'opening') {
    const o = findOpening(s.id);
    if (!o) { el.innerHTML = ''; return; }
    const isDoor = o.type === 'door';
    el.innerHTML = `
      <h3>${isDoor ? 'ドア' : '窓'}</h3>
      <label>幅(mm)
        <select id="ins-width">
          ${(isDoor ? [600, 700, 780, 850, 900, 1200, 1650] : [780, 1200, 1650, 1800, 2550])
            .map(w => `<option ${w === o.width ? 'selected' : ''}>${w}</option>`).join('')}
        </select>
      </label>
      ${isDoor ? `<div class="btn-row">
        <button id="ins-swing">開き勝手を反転 (R)</button>
        <button id="ins-hinge">吊元を反転</button>
      </div>` : ''}
      <div class="btn-row"><button id="ins-del" class="danger">削除 (Del)</button></div>`;
    $('#ins-width').addEventListener('change', e => { o.width = +e.target.value; editor.render(); commit(); });
    if (isDoor) {
      $('#ins-swing').addEventListener('click', () => { o.swing = -o.swing; editor.render(); commit(); });
      $('#ins-hinge').addEventListener('click', () => { o.hinge = o.hinge ? 0 : 1; editor.render(); commit(); });
    }
    $('#ins-del').addEventListener('click', removeSelected);
  }
}

// ---- テンプレート ------------------------------------------------------------
const tmplSel = $('#template-select');
for (const [key, t] of Object.entries(TEMPLATES)) {
  const opt = document.createElement('option');
  opt.value = key; opt.textContent = t.label;
  tmplSel.appendChild(opt);
}
tmplSel.value = '';
tmplSel.addEventListener('change', () => {
  if (!tmplSel.value) return;
  if (state.rooms.length || state.furniture.length) {
    if (!confirm('現在の間取りを置き換えます。よろしいですか？')) { tmplSel.value = ''; return; }
  }
  loadTemplate(tmplSel.value);
  tmplSel.value = '';
  renderInspector();
  editor.render();
  saveLocal();
  runAnalysis();
  pushHistory();
});

// ---- 保存・読み込み・書き出し --------------------------------------------------
$('#btn-export').addEventListener('click', () => {
  const blob = new Blob([serialize()], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'layout.json';
  a.click();
  URL.revokeObjectURL(a.href);
});
$('#file-import').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    deserialize(await file.text());
    renderInspector();
    editor.render();
    saveLocal();
    runAnalysis();
    pushHistory();
  } catch (err) {
    alert('読み込みに失敗しました: ' + err.message);
  }
  e.target.value = '';
});

// ---- 間取り図の読み取り（下絵 + AI認識） ---------------------------------------
let bgFile = null;

function fitView() {
  if (!state.rooms.length) return;
  const minX = Math.min(...state.rooms.map(r => r.x));
  const minY = Math.min(...state.rooms.map(r => r.y));
  const maxX = Math.max(...state.rooms.map(r => r.x + r.w));
  const maxY = Math.max(...state.rooms.map(r => r.y + r.h));
  const rect = canvas2d.getBoundingClientRect();
  if (rect.width < 300 || rect.height < 300) {
    // キャンバスサイズが取れない場合は既定ビューに戻す
    state.scale = 0.09;
    state.offsetX = 80;
    state.offsetY = 60;
    return;
  }
  const scale = Math.min(0.4, Math.max(0.02,
    Math.min(rect.width / (maxX - minX + 2000), rect.height / (maxY - minY + 2000))));
  state.scale = scale;
  state.offsetX = rect.width / 2 - ((minX + maxX) / 2) * scale;
  state.offsetY = rect.height / 2 - ((minY + maxY) / 2) * scale;
}

$('#bg-file').addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  bgFile = file;
  const img = new Image();
  img.onload = () => {
    // 初期スケール: 画像の長辺を10mと仮定（後で📏で合わせる）
    const mmPerPx = 10000 / Math.max(img.width, img.height);
    const rect = canvas2d.getBoundingClientRect();
    const [cx, cy] = editor.toWorld(rect.width / 2, rect.height / 2);
    state.bg = {
      img, mmPerPx,
      x: cx - (img.width * mmPerPx) / 2,
      y: cy - (img.height * mmPerPx) / 2,
      opacity: $('#bg-opacity').value / 100,
      visible: true,
    };
    $('#bg-controls').hidden = false;
    $('#bg-visible').checked = true;
    $('#ai-status').textContent = '';
    editor.render();
    // キー不要サーバー or 設定済みキーがあれば自動でAI読み取り開始
    detectServer().then(info => {
      const engine = engineSel.value;
      const hasKey = !!(((window.MADORI_KEYS || {})[engine] || '').trim() ||
        (localStorage.getItem(AI_KEY_STORE[engine]) || '').trim());
      if (info || hasKey) runAiRecognition();
      else $('#ai-status').textContent = '「🤖 AIで自動読み取り」を押すと間取りを自動構築します。';
    });
  };
  img.src = URL.createObjectURL(file);
  e.target.value = '';
});

$('#bg-opacity').addEventListener('input', e => { state.bg.opacity = e.target.value / 100; editor.render(); });
$('#bg-visible').addEventListener('change', e => { state.bg.visible = e.target.checked; editor.render(); });

const AI_KEY_STORE = { claude: 'madori-anthropic-key', gemini: 'madori-gemini-key' };
const AI_KEY_HELP = {
  claude: 'Anthropic APIキーを入力してください（このブラウザのlocalStorageにのみ保存されます）\n' +
    'キーは console.anthropic.com → API Keys で取得できます（有料）',
  gemini: 'Gemini APIキーを入力してください（このブラウザのlocalStorageにのみ保存されます）\n' +
    'キーは aistudio.google.com → 「Get API key」で無料で取得できます',
};

const engineSel = $('#ai-engine');
engineSel.value = localStorage.getItem('madori-ai-engine') || 'claude';
engineSel.addEventListener('change', () => localStorage.setItem('madori-ai-engine', engineSel.value));

// キー不要サーバー（server.js / Render）が見つかったらエンジン選択を隠す
detectServer().then(info => {
  if (info) engineSel.closest('.bg-row').hidden = true;
});

// ---- AI解析中の進捗オーバーレイ（表示中は背面操作不可） ----------------------
const aiOverlay = $('#ai-overlay');
let aiAbort = null;
let overlayTimer = null;

function showAiOverlay() {
  $('#ai-overlay-msg').textContent = 'AIが間取り図を解析中…';
  $('#ai-overlay-time').textContent = '0秒経過（通常30秒〜1分）';
  aiOverlay.hidden = false;
  const t0 = Date.now();
  overlayTimer = setInterval(() => {
    const sec = Math.round((Date.now() - t0) / 1000);
    $('#ai-overlay-time').textContent = `${sec}秒経過（通常30秒〜1分）`;
  }, 1000);
}

function hideAiOverlay() {
  aiOverlay.hidden = true;
  clearInterval(overlayTimer);
  overlayTimer = null;
}

$('#ai-cancel').addEventListener('click', () => {
  if (aiAbort) aiAbort.abort();
  $('#ai-overlay-msg').textContent = 'キャンセルしています…';
});

async function runAiRecognition() {
  if (!bgFile) { alert('先に間取り図画像を開いてください。'); return; }
  const serverInfo = await detectServer();
  let engine, key = '', fromConfig = false;
  if (serverInfo) {
    engine = 'server'; // サーバーがキーを持っているので入力不要
  } else {
    engine = engineSel.value;
    // キーの優先順位: config.local.js > localStorage > 入力ダイアログ
    const cfgKey = ((window.MADORI_KEYS || {})[engine] || '').trim();
    fromConfig = !!cfgKey;
    key = cfgKey || (localStorage.getItem(AI_KEY_STORE[engine]) || '').trim();
    if (!key) {
      key = (prompt(AI_KEY_HELP[engine]) || '').trim();
      if (!key) return;
      localStorage.setItem(AI_KEY_STORE[engine], key);
    }
  }
  if ((state.rooms.length || state.furniture.length) &&
    !confirm('現在の間取り・家具をAIの読み取り結果で置き換えます。よろしいですか？')) return;

  const status = $('#ai-status');
  const btn = $('#btn-ai');
  btn.disabled = true;
  aiAbort = new AbortController();
  showAiOverlay();
  try {
    const layout = await recognizeFloorplan(bgFile, { engine, apiKey: key, signal: aiAbort.signal },
      msg => { status.textContent = msg; $('#ai-overlay-msg').textContent = msg; });
    deserialize(JSON.stringify({ rooms: layout.rooms, openings: layout.openings, furniture: [] }));
    status.textContent = `✅ 読み取り完了: 部屋${layout.rooms.length}件・ドア/窓${layout.openings.length}件。数値は目安なので、下絵と重ねて確認・修正してください。`;
    fitView();
    renderInspector();
    editor.render();
    saveLocal();
    runAnalysis();
    pushHistory();
  } catch (err) {
    console.error(err);
    if (aiAbort.signal.aborted || (err && err.name === 'AbortError')) {
      status.textContent = 'AI読み取りをキャンセルしました。';
      hideAiOverlay();
      btn.disabled = false;
      return;
    }
    status.textContent = '';
    const msg = (err && err.message) ? err.message : String(err);
    const keyProblem = engine !== 'server' && err && (err.status === 401 ||
      (err.status === 400 || err.status === 403) && /api key|permission/i.test(msg));
    if (keyProblem) {
      if (fromConfig) {
        alert('config.local.js に記入されたAPIキーが無効です。ファイル内のキーを確認してください。');
      } else {
        localStorage.removeItem(AI_KEY_STORE[engine]);
        alert('APIキーが無効です。もう一度ボタンを押して正しいキーを入力してください。');
      }
    } else if (err && err.status === 429) {
      alert('利用上限（レート制限）に達しました。しばらく待ってから再試行してください。' +
        (engine === 'gemini' ? '\n※Gemini無料枠は回数制限があります。' : ''));
    } else {
      alert('読み取りに失敗しました: ' + msg);
    }
  } finally {
    hideAiOverlay();
    btn.disabled = false;
  }
}

$('#btn-ai').addEventListener('click', runAiRecognition);

// ---- 2D/3D タブ ---------------------------------------------------------------
let viewer = null;
const stage = $('#stage');
async function setView(mode) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.view === mode));
  stage.dataset.view = mode;
  if (mode === '3d') {
    try {
      if (!viewer) {
        viewer = await import('./viewer3d.js');
        viewer.initViewer($('#canvas3d'));
      }
      resize3d();
      viewer.buildScene(state);
      viewer.startLoop();
      $('#view3d-error').hidden = true;
    } catch (err) {
      console.error(err);
      $('#view3d-error').hidden = false;
    }
  } else {
    viewer?.stopLoop();
    editor.render();
  }
}
document.querySelectorAll('.tab-btn').forEach(b =>
  b.addEventListener('click', () => setView(b.dataset.view)));
$('#btn-refit')?.addEventListener('click', () => viewer?.refitCamera(state));
$('#btn-extwall')?.addEventListener('click', () => {
  if (!viewer) return;
  const v = !viewer.isExteriorTransparent();
  viewer.setExteriorTransparent(v);
  $('#btn-extwall').textContent = v ? '🧱 外壁: 透過中' : '🧱 外壁: 表示中';
});

function resize3d() {
  if (!viewer) return;
  const c = $('#canvas3d');
  viewer.resize(c.clientWidth, c.clientHeight);
}
new ResizeObserver(() => { editor.render(); resize3d(); }).observe(stage);

// ---- 初期描画 -------------------------------------------------------------------
editor.render();
renderInspector();
runAnalysis();
pushHistory();
