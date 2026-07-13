// 2D間取りエディタ（Canvas 描画 + マウス操作）
import { state, footprint, frontVec, nextId } from './state.js';
import { CATALOG_MAP } from './catalog.js';
import { roomEdges, edgeSegments, segRect, nearestEdge, rectsIntersect, collectSolidWallRects, WALL_T } from './geometry.js';

const SNAP = 50; // mm
const snap = v => Math.round(v / SNAP) * SNAP;

export class Editor2D {
  constructor(canvas, { onChange, onSelect, onToolReset }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onChange = onChange || (() => {});
    this.onSelect = onSelect || (() => {});
    this.onToolReset = onToolReset || (() => {});
    this.drag = null;       // 進行中の操作
    this.hoverEdge = null;  // ドア/窓ツールのプレビュー
    this.calibPts = [];     // スケール合わせの2点
    this.bindEvents();
  }

  // ---- 座標変換 ----------------------------------------------------------
  toWorld(px, py) {
    return [(px - state.offsetX) / state.scale, (py - state.offsetY) / state.scale];
  }

  bindEvents() {
    const c = this.canvas;
    c.addEventListener('pointerdown', e => this.onDown(e));
    c.addEventListener('pointermove', e => this.onMove(e));
    c.addEventListener('pointerup', e => this.onUp(e));
    c.addEventListener('contextmenu', e => e.preventDefault());
    c.addEventListener('wheel', e => {
      e.preventDefault();
      const rect = c.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const [wx, wy] = this.toWorld(mx, my);
      const factor = Math.pow(1.0015, -e.deltaY);
      state.scale = Math.min(0.4, Math.max(0.02, state.scale * factor));
      state.offsetX = mx - wx * state.scale;
      state.offsetY = my - wy * state.scale;
      this.render();
    }, { passive: false });
  }

  localPos(e) {
    const rect = this.canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  onDown(e) {
    this.canvas.setPointerCapture(e.pointerId);
    const [mx, my] = this.localPos(e);
    const [wx, wy] = this.toWorld(mx, my);

    if (e.button === 2 || e.button === 1 || state.tool === 'pan') {
      this.drag = { kind: 'pan', sx: mx, sy: my, ox: state.offsetX, oy: state.offsetY };
      return;
    }

    if (state.tool === 'room') {
      this.drag = { kind: 'newroom', x0: snap(wx), y0: snap(wy), x1: snap(wx), y1: snap(wy) };
      return;
    }

    if (state.tool === 'bgmove') {
      if (state.bg.img) this.drag = { kind: 'bg', sx: wx, sy: wy, ox: state.bg.x, oy: state.bg.y };
      return;
    }

    if (state.tool === 'calib') {
      if (!state.bg.img) return;
      this.calibPts.push([wx, wy]);
      if (this.calibPts.length === 2) {
        const [p1, p2] = this.calibPts;
        const measured = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
        this.calibPts = [];
        const input = prompt('クリックした2点間の実際の距離をmmで入力してください\n（例: 1間=1820、6帖の部屋の長辺=3640）', '3640');
        const real = parseFloat(input);
        if (real > 0 && measured > 0) {
          const f = real / measured;
          const bg = state.bg;
          // 1点目を固定点としてスケールを変更
          bg.x = p1[0] - (p1[0] - bg.x) * f;
          bg.y = p1[1] - (p1[1] - bg.y) * f;
          bg.mmPerPx *= f;
        }
        state.tool = 'select';
        this.onToolReset();
      }
      this.render();
      return;
    }

    if (state.tool === 'door' || state.tool === 'window') {
      const hit = nearestEdge(state.rooms, wx, wy, 400);
      if (hit) {
        const o = {
          id: nextId(),
          type: state.tool,
          orient: hit.edge.horiz ? 'h' : 'v',
          x: hit.edge.horiz ? snap(hit.pos) : hit.edge.x1,
          y: hit.edge.horiz ? hit.edge.y1 : snap(hit.pos),
          width: state.tool === 'door' ? 780 : 1650,
          swing: 1, hinge: 0,
        };
        state.openings.push(o);
        state.selection = { type: 'opening', id: o.id };
        this.onSelect(state.selection);
        this.onChange();
        this.render();
      }
      return;
    }

    // ---- select ツール ----
    // 1. 家具（上にあるものを優先 = 配列の後ろから）
    for (let i = state.furniture.length - 1; i >= 0; i--) {
      const f = state.furniture[i];
      const r = footprint(f);
      if (wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h) {
        state.selection = { type: 'furniture', id: f.id };
        this.onSelect(state.selection);
        this.drag = { kind: 'furniture', id: f.id, dx: f.cx - wx, dy: f.cy - wy };
        this.render();
        return;
      }
    }
    // 2. 開口部
    for (const o of state.openings) {
      const half = o.width / 2 + 60;
      const hit = o.orient === 'h'
        ? Math.abs(wy - o.y) < 180 && Math.abs(wx - o.x) < half
        : Math.abs(wx - o.x) < 180 && Math.abs(wy - o.y) < half;
      if (hit) {
        state.selection = { type: 'opening', id: o.id };
        this.onSelect(state.selection);
        this.drag = { kind: 'opening', id: o.id };
        this.render();
        return;
      }
    }
    // 3. 部屋のリサイズハンドル（選択中の部屋）
    if (state.selection?.type === 'room') {
      const room = state.rooms.find(r => r.id === state.selection.id);
      if (room) {
        const hs = 12 / state.scale;
        const corners = [
          ['nw', room.x, room.y], ['ne', room.x + room.w, room.y],
          ['sw', room.x, room.y + room.h], ['se', room.x + room.w, room.y + room.h],
        ];
        for (const [name, cx, cy] of corners) {
          if (Math.abs(wx - cx) < hs && Math.abs(wy - cy) < hs) {
            this.drag = { kind: 'resize', id: room.id, corner: name, orig: { ...room } };
            return;
          }
        }
      }
    }
    // 4. 部屋本体
    for (let i = state.rooms.length - 1; i >= 0; i--) {
      const r = state.rooms[i];
      if (wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h) {
        state.selection = { type: 'room', id: r.id };
        this.onSelect(state.selection);
        this.drag = { kind: 'room', id: r.id, dx: r.x - wx, dy: r.y - wy, ox: r.x, oy: r.y };
        this.render();
        return;
      }
    }
    // 5. 空クリック → 選択解除 or パン
    state.selection = null;
    this.onSelect(null);
    this.drag = { kind: 'pan', sx: mx, sy: my, ox: state.offsetX, oy: state.offsetY };
    this.render();
  }

  onMove(e) {
    const [mx, my] = this.localPos(e);
    const [wx, wy] = this.toWorld(mx, my);

    if (state.tool === 'door' || state.tool === 'window') {
      this.hoverEdge = nearestEdge(state.rooms, wx, wy, 400);
      this.render();
    }
    if (!this.drag) return;
    const d = this.drag;

    if (d.kind === 'pan') {
      state.offsetX = d.ox + (mx - d.sx);
      state.offsetY = d.oy + (my - d.sy);
    } else if (d.kind === 'bg') {
      state.bg.x = d.ox + (wx - d.sx);
      state.bg.y = d.oy + (wy - d.sy);
    } else if (d.kind === 'newroom') {
      d.x1 = snap(wx); d.y1 = snap(wy);
    } else if (d.kind === 'furniture') {
      const f = state.furniture.find(f => f.id === d.id);
      if (f) { f.cx = snap(wx + d.dx); f.cy = snap(wy + d.dy); }
    } else if (d.kind === 'opening') {
      const o = state.openings.find(o => o.id === d.id);
      const hit = nearestEdge(state.rooms, wx, wy, 500);
      if (o && hit) {
        o.orient = hit.edge.horiz ? 'h' : 'v';
        if (hit.edge.horiz) { o.x = snap(hit.pos); o.y = hit.edge.y1; }
        else { o.x = hit.edge.x1; o.y = snap(hit.pos); }
      }
    } else if (d.kind === 'room') {
      const r = state.rooms.find(r => r.id === d.id);
      if (r) {
        const nx = snap(wx + d.dx), ny = snap(wy + d.dy);
        const shiftX = nx - r.x, shiftY = ny - r.y;
        // 部屋のエッジ上の開口部も一緒に移動
        for (const o of state.openings) {
          if (isOnRoom(o, r)) { o.x += shiftX; o.y += shiftY; }
        }
        r.x = nx; r.y = ny;
      }
    } else if (d.kind === 'resize') {
      const r = state.rooms.find(r => r.id === d.id);
      if (r) {
        const o = d.orig;
        let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
        if (d.corner.includes('w')) x0 = snap(wx);
        if (d.corner.includes('e')) x1 = snap(wx);
        if (d.corner.includes('n')) y0 = snap(wy);
        if (d.corner.includes('s')) y1 = snap(wy);
        r.x = Math.min(x0, x1); r.y = Math.min(y0, y1);
        r.w = Math.max(900, Math.abs(x1 - x0)); r.h = Math.max(900, Math.abs(y1 - y0));
      }
    }
    this.render();
  }

  onUp(e) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === 'newroom') {
      const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1);
      const w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0);
      if (w >= 900 && h >= 900) {
        const room = { id: nextId(), name: `部屋${state.rooms.length + 1}`, x, y, w, h };
        state.rooms.push(room);
        state.selection = { type: 'room', id: room.id };
        this.onSelect(state.selection);
      }
      this.render();
    }
    if (d.kind !== 'pan' && d.kind !== 'bg') this.onChange();
  }

  // ---- 描画 ---------------------------------------------------------------
  render() {
    const c = this.canvas, ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const cw = c.clientWidth, ch = c.clientHeight;
    if (c.width !== cw * dpr || c.height !== ch * dpr) { c.width = cw * dpr; c.height = ch * dpr; }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#f4f1ea';
    ctx.fillRect(0, 0, cw, ch);

    // 以降はワールド座標(mm)で描画
    ctx.setTransform(dpr * state.scale, 0, 0, dpr * state.scale, dpr * state.offsetX, dpr * state.offsetY);
    const s = state.scale;

    // 下絵（間取り図画像）
    if (state.bg.img && state.bg.visible) {
      ctx.save();
      ctx.globalAlpha = state.bg.opacity;
      ctx.drawImage(state.bg.img, state.bg.x, state.bg.y,
        state.bg.img.width * state.bg.mmPerPx, state.bg.img.height * state.bg.mmPerPx);
      ctx.restore();
    }

    this.drawGrid(ctx, cw, ch, s);

    // スケール合わせの1点目マーカー
    for (const [px, py] of this.calibPts) {
      ctx.beginPath();
      ctx.arc(px, py, 8 / s, 0, Math.PI * 2);
      ctx.fillStyle = '#e5484d';
      ctx.fill();
    }

    // 部屋の床（下絵表示中は透かして下絵が見えるように）
    const bgActive = state.bg.img && state.bg.visible;
    for (const r of state.rooms) {
      ctx.fillStyle = bgActive ? 'rgba(251,248,241,0.45)' : '#fbf8f1';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      // 畳目安のうっすらグリッド
      ctx.strokeStyle = 'rgba(0,0,0,0.04)';
      ctx.lineWidth = 8;
      for (let gx = r.x + 900; gx < r.x + r.w; gx += 900) {
        ctx.beginPath(); ctx.moveTo(gx, r.y); ctx.lineTo(gx, r.y + r.h); ctx.stroke();
      }
      for (let gy = r.y + 900; gy < r.y + r.h; gy += 900) {
        ctx.beginPath(); ctx.moveTo(r.x, gy); ctx.lineTo(r.x + r.w, gy); ctx.stroke();
      }
    }

    // 壁（開口部で分割した solid 区間のみ描く）
    ctx.fillStyle = '#3d3a35';
    for (const r of state.rooms) {
      for (const e of roomEdges(r)) {
        for (const seg of edgeSegments(e, state.openings)) {
          if (seg.type !== 'solid') continue;
          const rect = segRect(e, seg.a, seg.b);
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
        }
      }
    }

    // 開口部
    const doorList = state.openings.filter(o => o.type === 'door');
    for (const o of state.openings) {
      const sel = state.selection?.type === 'opening' && state.selection.id === o.id;
      if (o.type === 'window') this.drawWindow(ctx, o, sel);
      else this.drawDoor(ctx, o, sel, doorList.indexOf(o) + 1);
    }

    // 家具
    for (const f of state.furniture) this.drawFurniture(ctx, f);

    // 部屋のラベルと選択ハンドル
    for (const r of state.rooms) {
      const tatami = (r.w * r.h / 1e6 / 1.62).toFixed(1);
      ctx.fillStyle = '#8a8378';
      ctx.font = `${Math.max(140, 13 / s)}px sans-serif`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(`${r.name}  ${(r.w / 1000).toFixed(1)}×${(r.h / 1000).toFixed(1)}m (${tatami}畳)`, r.x + 140, r.y + 120);
      if (state.selection?.type === 'room' && state.selection.id === r.id) {
        ctx.strokeStyle = '#2f7fe0';
        ctx.lineWidth = 3 / s;
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.fillStyle = '#2f7fe0';
        const hs = 7 / s;
        for (const [cx, cy] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]) {
          ctx.fillRect(cx - hs, cy - hs, hs * 2, hs * 2);
        }
      }
    }

    // 分析結果: 動線パス
    if (state.analysis) {
      for (const p of state.analysis.paths) {
        ctx.strokeStyle = p.width >= 700 ? 'rgba(34,160,107,0.75)' : p.width >= 550 ? 'rgba(240,140,20,0.8)' : 'rgba(229,72,77,0.85)';
        ctx.lineWidth = 45;
        ctx.setLineDash([160, 110]);
        ctx.beginPath();
        p.pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
        ctx.stroke();
        ctx.setLineDash([]);
        if (p.pinch) {
          ctx.fillStyle = '#20242c';
          ctx.font = `${Math.max(160, 12 / s)}px sans-serif`;
          ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
          ctx.fillText(`${p.width}mm`, p.pinch[0], p.pinch[1] - 90);
        }
      }
      // 警告マーカー
      const colors = { error: '#e5484d', warn: '#f08c14', info: '#3b82f6', ok: '#22a06b' };
      let n = 0;
      for (const w of state.analysis.warnings) {
        if (w.cx == null || w.sev === 'ok') { if (w.sev !== 'ok') n++; continue; }
        n++;
        const R = Math.max(140, 11 / s);
        ctx.beginPath();
        ctx.arc(w.cx, w.cy, R, 0, Math.PI * 2);
        ctx.fillStyle = colors[w.sev];
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = R * 0.14;
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.font = `bold ${R * 1.15}px sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(n), w.cx, w.cy + R * 0.05);
      }
    }

    // 新規部屋のラバーバンド
    if (this.drag?.kind === 'newroom') {
      const d = this.drag;
      ctx.strokeStyle = '#2f7fe0';
      ctx.lineWidth = 3 / s;
      ctx.setLineDash([12 / s, 8 / s]);
      ctx.strokeRect(Math.min(d.x0, d.x1), Math.min(d.y0, d.y1), Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      ctx.setLineDash([]);
      ctx.fillStyle = '#2f7fe0';
      ctx.font = `${13 / s}px sans-serif`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillText(`${(Math.abs(d.x1 - d.x0) / 1000).toFixed(1)} × ${(Math.abs(d.y1 - d.y0) / 1000).toFixed(1)} m`,
        Math.min(d.x0, d.x1), Math.min(d.y0, d.y1) - 60);
    }

    // ドア/窓ツールのスナップ表示
    if ((state.tool === 'door' || state.tool === 'window') && this.hoverEdge) {
      const h = this.hoverEdge;
      const px = h.edge.horiz ? h.pos : h.edge.x1;
      const py = h.edge.horiz ? h.edge.y1 : h.pos;
      ctx.beginPath();
      ctx.arc(px, py, 9 / s, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(47,127,224,0.6)';
      ctx.fill();
    }
  }

  drawGrid(ctx, cw, ch, s) {
    const [x0, y0] = this.toWorld(0, 0);
    const [x1, y1] = this.toWorld(cw, ch);
    const step = 1000;
    ctx.lineWidth = 1 / s;
    ctx.strokeStyle = 'rgba(0,0,0,0.07)';
    for (let x = Math.floor(x0 / step) * step; x < x1; x += step) {
      ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.stroke();
    }
    for (let y = Math.floor(y0 / step) * step; y < y1; y += step) {
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
    }
  }

  drawDoor(ctx, o, sel, num) {
    const half = o.width / 2;
    // 開口ギャップ（壁帯を消す）
    ctx.fillStyle = '#fbf8f1';
    if (o.orient === 'h') ctx.fillRect(o.x - half, o.y - WALL_T / 2 - 6, o.width, WALL_T + 12);
    else ctx.fillRect(o.x - WALL_T / 2 - 6, o.y - half, WALL_T + 12, o.width);

    // ヒンジと開閉軌跡
    const hx = o.orient === 'h' ? (o.hinge ? o.x + half : o.x - half) : o.x;
    const hy = o.orient === 'h' ? o.y : (o.hinge ? o.y + half : o.y - half);
    const a0 = o.orient === 'h' ? (o.hinge ? Math.PI : 0) : (o.hinge ? -Math.PI / 2 : Math.PI / 2);
    const sweep = o.orient === 'h'
      ? (o.hinge ? -1 : 1) * (o.swing > 0 ? 1 : -1)
      : (o.hinge ? -1 : 1) * (o.swing > 0 ? -1 : 1);
    const a1 = a0 + sweep * Math.PI / 2;

    ctx.strokeStyle = sel ? '#2f7fe0' : '#8a7a5a';
    ctx.lineWidth = sel ? 40 : 25;
    ctx.beginPath();
    ctx.arc(hx, hy, o.width, Math.min(a0, a1), Math.max(a0, a1));
    ctx.stroke();
    // 扉本体（開いた状態の線）
    ctx.lineWidth = sel ? 70 : 50;
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(hx + Math.cos(a1) * o.width, hy + Math.sin(a1) * o.width);
    ctx.stroke();

    // ドア番号バッジ
    ctx.beginPath();
    ctx.arc(o.x, o.y, 130, 0, Math.PI * 2);
    ctx.fillStyle = sel ? '#2f7fe0' : '#6b5d40';
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 160px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(num), o.x, o.y + 8);
  }

  drawWindow(ctx, o, sel) {
    const half = o.width / 2;
    ctx.fillStyle = '#fbf8f1';
    ctx.strokeStyle = sel ? '#2f7fe0' : '#5aa7d6';
    ctx.lineWidth = 30;
    if (o.orient === 'h') {
      ctx.fillRect(o.x - half, o.y - WALL_T / 2 - 4, o.width, WALL_T + 8);
      ctx.strokeRect(o.x - half, o.y - WALL_T / 2, o.width, WALL_T);
      ctx.beginPath(); ctx.moveTo(o.x - half, o.y); ctx.lineTo(o.x + half, o.y); ctx.stroke();
    } else {
      ctx.fillRect(o.x - WALL_T / 2 - 4, o.y - half, WALL_T + 8, o.width);
      ctx.strokeRect(o.x - WALL_T / 2, o.y - half, WALL_T, o.width);
      ctx.beginPath(); ctx.moveTo(o.x, o.y - half); ctx.lineTo(o.x, o.y + half); ctx.stroke();
    }
  }

  drawFurniture(ctx, f) {
    const c = CATALOG_MAP[f.key];
    const r = footprint(f);
    const sel = state.selection?.type === 'furniture' && state.selection.id === f.id;

    // 衝突チェック（表示用の簡易判定）
    let bad = false;
    const walls = collectSolidWallRects(state.rooms, state.openings, true);
    for (const w of walls) if (rectsIntersect(r, w, 10)) { bad = true; break; }
    if (!bad) {
      for (const g of state.furniture) {
        if (g.id === f.id) continue;
        if (rectsIntersect(r, footprint(g), 10)) { bad = true; break; }
      }
    }

    ctx.save();
    ctx.translate(f.cx, f.cy);
    ctx.rotate((f.rot * Math.PI) / 180);
    const w = c.w, d = c.d;
    ctx.fillStyle = c.color;
    ctx.strokeStyle = bad ? '#e5484d' : sel ? '#2f7fe0' : 'rgba(0,0,0,0.45)';
    ctx.lineWidth = bad || sel ? 45 : 20;
    roundRect(ctx, -w / 2, -d / 2, w, d, 60);
    ctx.fill();
    ctx.stroke();

    // 正面矢印
    if (c.front) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.moveTo(-90, d / 2 - 150);
      ctx.lineTo(90, d / 2 - 150);
      ctx.lineTo(0, d / 2 - 20);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // ラベル（常に水平）
    const fs = Math.min(Math.max(Math.min(r.w, r.h) * 0.22, 150), 260);
    ctx.fillStyle = '#2b2823';
    ctx.font = `${fs}px sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(c.label, f.cx, f.cy);
  }
}

function isOnRoom(o, r) {
  const eps = 160;
  if (o.orient === 'h') {
    return (Math.abs(o.y - r.y) <= eps || Math.abs(o.y - (r.y + r.h)) <= eps) &&
      o.x >= r.x - eps && o.x <= r.x + r.w + eps;
  }
  return (Math.abs(o.x - r.x) <= eps || Math.abs(o.x - (r.x + r.w)) <= eps) &&
    o.y >= r.y - eps && o.y <= r.y + r.h + eps;
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
