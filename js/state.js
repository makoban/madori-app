import { CATALOG_MAP } from './catalog.js';

let idCounter = 1;
export const nextId = () => idCounter++;

export const state = {
  // 表示 (mm → px 変換)
  scale: 0.09,
  offsetX: 80,
  offsetY: 60,
  tool: 'select',           // select | room | door | window
  rooms: [],                // {id, name, x, y, w, h}  (mm, 左上基準)
  openings: [],             // {id, type:'door'|'window', x, y, orient:'h'|'v', width, swing:1|-1, hinge:0|1}
  furniture: [],            // {id, key, cx, cy, rot}   (mm, 中心基準, rot: 0/90/180/270)
  selection: null,          // {type:'room'|'opening'|'furniture', id}
  analysis: null,           // {warnings:[...], paths:[...]}
  // 下絵（間取り図画像のトレース用。保存対象外）
  bg: { img: null, x: 0, y: 0, mmPerPx: 10, opacity: 0.5, visible: true },
};

// 家具の軸平行フットプリント（回転を考慮した外接矩形, mm）
export function footprint(f) {
  const c = CATALOG_MAP[f.key];
  const swap = (((f.rot % 360) + 360) % 360) % 180 !== 0;
  const fw = swap ? c.d : c.w;
  const fd = swap ? c.w : c.d;
  return { x: f.cx - fw / 2, y: f.cy - fd / 2, w: fw, h: fd };
}

// 正面方向の単位ベクトル（rot=0 で画面下向き +y、時計回りに回転）
export function frontVec(rot) {
  const t = ((rot % 360) + 360) % 360;
  if (t === 0) return [0, 1];
  if (t === 90) return [-1, 0];
  if (t === 180) return [0, -1];
  return [1, 0];
}

export function findRoom(id) { return state.rooms.find(r => r.id === id); }
export function findOpening(id) { return state.openings.find(o => o.id === id); }
export function findFurniture(id) { return state.furniture.find(f => f.id === id); }

export function deleteSelected() {
  const s = state.selection;
  if (!s) return false;
  if (s.type === 'room') state.rooms = state.rooms.filter(r => r.id !== s.id);
  if (s.type === 'opening') state.openings = state.openings.filter(o => o.id !== s.id);
  if (s.type === 'furniture') state.furniture = state.furniture.filter(f => f.id !== s.id);
  state.selection = null;
  return true;
}

// ---- 保存・読み込み ----------------------------------------------------
export function serialize() {
  return JSON.stringify({
    version: 1,
    rooms: state.rooms,
    openings: state.openings,
    furniture: state.furniture,
  }, null, 2);
}

export function deserialize(json) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  state.rooms = (data.rooms || []).map(r => ({ ...r }));
  state.openings = (data.openings || []).map(o => ({ ...o }));
  state.furniture = (data.furniture || []).filter(f => CATALOG_MAP[f.key]).map(f => ({ ...f }));
  state.selection = null;
  state.analysis = null;
  const maxId = Math.max(0,
    ...state.rooms.map(r => r.id || 0),
    ...state.openings.map(o => o.id || 0),
    ...state.furniture.map(f => f.id || 0));
  idCounter = maxId + 1;
}

const LS_KEY = 'madori-app-v1';
export function saveLocal() {
  try { localStorage.setItem(LS_KEY, serialize()); } catch (e) { /* ignore */ }
}
export function loadLocal() {
  try {
    const j = localStorage.getItem(LS_KEY);
    if (!j) return false;
    deserialize(j);
    return true;
  } catch (e) { return false; }
}

// ---- テンプレート ------------------------------------------------------
export const TEMPLATES = {
  empty: { label: '空の間取り', rooms: [], openings: [], furniture: [] },
  oneroom: {
    label: 'ワンルーム(8畳)',
    rooms: [{ id: 1, name: '洋室', x: 0, y: 0, w: 3600, h: 3600 }],
    openings: [
      { id: 10, type: 'door', x: 700, y: 3600, orient: 'h', width: 780, swing: -1, hinge: 0 },
      { id: 11, type: 'window', x: 1800, y: 0, orient: 'h', width: 1650, swing: 1, hinge: 0 },
    ],
    furniture: [
      { id: 20, key: 'bedS', cx: 3050, cy: 1100, rot: 0 },
      { id: 21, key: 'tv43', cx: 260, cy: 2000, rot: 270 },
      { id: 22, key: 'lowtable', cx: 1100, cy: 2000, rot: 90 },
      { id: 23, key: 'fridge', cx: 3200, cy: 2450, rot: 90 },
      { id: 24, key: 'washer', cx: 3200, cy: 3200, rot: 90 },
    ],
  },
  ldk1: {
    label: '1LDK',
    rooms: [
      { id: 1, name: 'LDK', x: 0, y: 0, w: 4500, h: 4500 },
      { id: 2, name: '寝室', x: 4500, y: 0, w: 2700, h: 3600 },
    ],
    openings: [
      { id: 10, type: 'door', x: 4500, y: 700, orient: 'v', width: 780, swing: -1, hinge: 0 },
      { id: 11, type: 'door', x: 900, y: 4500, orient: 'h', width: 780, swing: -1, hinge: 0 },
      { id: 12, type: 'window', x: 2200, y: 0, orient: 'h', width: 1650, swing: 1, hinge: 0 },
      { id: 13, type: 'window', x: 7200, y: 1800, orient: 'v', width: 1650, swing: 1, hinge: 0 },
    ],
    furniture: [
      { id: 20, key: 'kitchen', cx: 380, cy: 1200, rot: 270 },
      { id: 21, key: 'fridge', cx: 410, cy: 2700, rot: 270 },
      { id: 22, key: 'tableD', cx: 2750, cy: 1700, rot: 0 },
      { id: 23, key: 'chair', cx: 2750, cy: 1050, rot: 0 },
      { id: 24, key: 'chair', cx: 2750, cy: 2350, rot: 180 },
      { id: 25, key: 'tv55', cx: 4240, cy: 3300, rot: 90 },
      { id: 26, key: 'sofa', cx: 2100, cy: 3400, rot: 270 },
      { id: 27, key: 'bedD', cx: 5600, cy: 1100, rot: 0 },
      { id: 28, key: 'shelf', cx: 5900, cy: 3340, rot: 180 },
    ],
  },
};

export function loadTemplate(name) {
  const t = TEMPLATES[name];
  if (!t) return;
  deserialize(JSON.stringify(t));
}
