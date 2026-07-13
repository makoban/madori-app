// 間取り分析: 動線の幅（最狭部）・家具の干渉・生活スペースのルールチェック
import { footprint, frontVec } from './state.js';
import { CATALOG_MAP } from './catalog.js';
import { collectSolidWallRects, rectsIntersect, pointInRect, roomEdges, edgeSegments, segRect } from './geometry.js';

const CELL = 50; // 解析グリッド解像度 (mm)

export function analyze(state) {
  const warnings = [];
  const paths = [];
  const { rooms, openings, furniture } = state;

  if (!rooms.length) {
    warnings.push({ sev: 'info', msg: '部屋がありません。「部屋」ツールでドラッグして間取りを描いてください。' });
    return { warnings, paths };
  }

  const items = furniture.map(f => ({ f, r: footprint(f), c: CATALOG_MAP[f.key] }));
  const solidWalls = collectSolidWallRects(rooms, openings, true);
  const doors = openings.filter(o => o.type === 'door');
  const windows = openings.filter(o => o.type === 'window');

  const blockedBy = (rect, exceptId = null) => {
    for (const w of solidWalls) if (rectsIntersect(rect, w)) return '壁';
    for (const it of items) {
      if (it.f.id === exceptId) continue;
      if (rectsIntersect(rect, it.r)) return `「${it.c.label}」`;
    }
    return null;
  };

  // ---- 1. 重なり・壁への食い込み・部屋の外 ------------------------------
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (rectsIntersect(items[i].r, items[j].r, 10)) {
        warnings.push({
          sev: 'error',
          msg: `「${items[i].c.label}」と「${items[j].c.label}」が重なっています`,
          cx: (items[i].f.cx + items[j].f.cx) / 2, cy: (items[i].f.cy + items[j].f.cy) / 2,
        });
      }
    }
  }
  for (const it of items) {
    for (const w of solidWalls) {
      if (rectsIntersect(it.r, w, 10)) {
        warnings.push({ sev: 'error', msg: `「${it.c.label}」が壁に食い込んでいます`, cx: it.f.cx, cy: it.f.cy });
        break;
      }
    }
    if (!rooms.some(r => pointInRect(it.f.cx, it.f.cy, r))) {
      warnings.push({ sev: 'warn', msg: `「${it.c.label}」が部屋の外に置かれています`, cx: it.f.cx, cy: it.f.cy });
    }
  }

  // ---- 2. 家具ごとの前方・周囲スペース ---------------------------------
  for (const it of items) {
    const { f, r, c } = it;
    if (c.frontNeed) {
      const fr = frontRect(f, r, c.frontNeed);
      const blk = blockedBy(fr, f.id);
      if (blk) {
        const what = c.kind === 'fridge' ? '扉の開閉・出し入れ'
          : c.kind === 'kitchen' ? '調理時の立ちスペース'
          : c.kind === 'washer' ? '洗濯物の出し入れ'
          : '引き出しの開閉';
        warnings.push({
          sev: 'warn',
          msg: `「${c.label}」の前に${blk}があり、${what}のスペース(${c.frontNeed}mm)が足りません`,
          cx: fr.x + fr.w / 2, cy: fr.y + fr.h / 2,
        });
      }
    }
    if (c.kind === 'chair') {
      const rear = frontRect(f, r, 500, true);
      const blk = blockedBy(rear, f.id);
      if (blk && !blk.includes('テーブル')) {
        warnings.push({
          sev: 'warn',
          msg: `「${c.label}」の後ろに${blk}があり、椅子を引くスペース(500mm)が足りません`,
          cx: rear.x + rear.w / 2, cy: rear.y + rear.h / 2,
        });
      }
    }
    if (c.kind === 'bed') {
      // 長辺の両側 300mm をチェック。両側ふさがっていたら警告
      const long = r.h >= r.w;
      const s1 = long ? { x: r.x - 300, y: r.y, w: 300, h: r.h } : { x: r.x, y: r.y - 300, w: r.w, h: 300 };
      const s2 = long ? { x: r.x + r.w, y: r.y, w: 300, h: r.h } : { x: r.x, y: r.y + r.h, w: r.w, h: 300 };
      if (blockedBy(s1, f.id) && blockedBy(s2, f.id)) {
        warnings.push({
          sev: 'warn',
          msg: `「${c.label}」の両側がふさがっています。片側は300mm以上あけると布団の上げ下ろしがしやすくなります`,
          cx: f.cx, cy: f.cy,
        });
      }
    }
  }

  // ---- 3. テレビの視聴距離 ---------------------------------------------
  for (const tv of items.filter(i => i.c.kind === 'tv')) {
    const sofas = items.filter(i => i.c.kind === 'sofa' || i.c.kind === 'bed');
    if (!sofas.length) continue;
    let best = null;
    for (const s of sofas) {
      const d = Math.hypot(s.f.cx - tv.f.cx, s.f.cy - tv.f.cy);
      if (!best || d < best.d) best = { s, d };
    }
    const rec = tv.c.screenH * 3;
    const dm = (best.d / 1000).toFixed(1);
    if (best.d < rec) {
      warnings.push({
        sev: 'info',
        msg: `「${tv.c.label}」と「${best.s.c.label}」の距離が約${dm}mです。目安(画面高さ×3=${(rec / 1000).toFixed(1)}m)より近めです`,
        cx: (tv.f.cx + best.s.f.cx) / 2, cy: (tv.f.cy + best.s.f.cy) / 2,
      });
    }
  }

  // ---- 4. ドアの開閉範囲 -------------------------------------------------
  doors.forEach((o, di) => {
    const pts = swingSamplePoints(o);
    for (const it of items) {
      if (pts.some(p => pointInRect(p[0], p[1], it.r))) {
        warnings.push({
          sev: 'warn',
          msg: `ドア${circled(di + 1)}の開閉範囲に「${it.c.label}」がかかっています`,
          cx: o.x, cy: o.y,
        });
        break;
      }
    }
  });

  // ---- 5. 窓の前の背の高い家具 -------------------------------------------
  for (const w of windows) {
    const band = w.orient === 'h'
      ? { x: w.x - w.width / 2, y: w.y - 400, w: w.width, h: 800 }
      : { x: w.x - 400, y: w.y - w.width / 2, w: 800, h: w.width };
    for (const it of items) {
      if (it.c.h >= 800 && rectsIntersect(band, it.r)) {
        warnings.push({
          sev: 'info',
          msg: `窓の前に「${it.c.label}」(高さ${it.c.h}mm)があり、光や開閉を妨げる可能性があります`,
          cx: w.x, cy: w.y,
        });
      }
    }
  }

  // ---- 6. 動線（玄関から各ドアへの通路幅） --------------------------------
  // 全ドアペアだと組み合わせ爆発で警告が洪水になるため、玄関（外部に面した
  // ドア）を起点に各ドアへの経路だけを分析する
  if (doors.length >= 2) {
    const grid = buildGrid(rooms, openings, items);
    const isExterior = o => {
      const pts = o.orient === 'h'
        ? [[o.x, o.y - 250], [o.x, o.y + 250]]
        : [[o.x - 250, o.y], [o.x + 250, o.y]];
      return pts.some(([px, py]) => !rooms.some(r => pointInRect(px, py, r)));
    };
    let originIdx = doors.findIndex(isExterior);
    const originLabel = originIdx >= 0 ? '玄関' : 'ドア';
    if (originIdx < 0) originIdx = 0;
    const origin = doors[originIdx];

    const okWidths = [];
    const allPaths = [];
    const pinchGroups = new Map(); // 同じ最狭地点を通る経路をまとめる
    for (let j = 0; j < doors.length; j++) {
      if (j === originIdx) continue;
      const res = widestPath(grid, origin, doors[j]);
      const name = `${originLabel}${circled(originIdx + 1)}→ドア${circled(j + 1)}`;
      if (!res) {
        warnings.push({
          sev: 'error',
          msg: `${name} の通れる経路が見つかりません（家具や間取りを確認してください）`,
          cx: doors[j].x, cy: doors[j].y,
        });
        continue;
      }
      if (res.zoneOnly) continue; // 隣接ドア同士は通路幅の評価対象外
      const width = Math.round(res.bottleneck * 2 / 10) * 10; // 目安の通路幅
      let sev = null, note = '';
      if (width < 550) { sev = 'error'; note = '人がまっすぐ通れない狭さです'; }
      else if (width < 650) { sev = 'warn'; note = '体を横にしないと通りにくい狭さです'; }
      else if (width < 750) { sev = 'info'; note = 'やや狭め（廊下の有効幅の目安は750mm以上）'; }
      if (sev) {
        const key = `${Math.round(res.pinch[0] / 400)},${Math.round(res.pinch[1] / 400)}`;
        const g = pinchGroups.get(key);
        if (g) {
          g.count++;
          if (width < g.width) { g.width = width; g.sev = sev; g.note = note; }
        } else {
          pinchGroups.set(key, { sev, note, width, count: 1, name, cx: res.pinch[0], cy: res.pinch[1] });
        }
      } else {
        okWidths.push(width);
      }
      allPaths.push({ pts: res.pts, width, pinch: res.pinch, ok: !sev });
    }
    for (const g of pinchGroups.values()) {
      const who = g.count > 1 ? `${g.count}経路（${g.name} ほか）` : g.name;
      warnings.push({ sev: g.sev, msg: `${who} の最狭部が約${g.width}mm。${g.note}`, cx: g.cx, cy: g.cy });
    }
    if (okWidths.length) {
      warnings.push({
        sev: 'ok',
        msg: `${originLabel}からの動線OK: ${okWidths.length}経路（最狭部 約${Math.min(...okWidths)}mm）`,
      });
    }
    // 2Dの描画: 経路が多いときは問題のある経路だけ表示して見やすくする
    const problems = allPaths.filter(p => !p.ok);
    paths.push(...(allPaths.length <= 3 ? allPaths : (problems.length ? problems : allPaths.slice(0, 1))));
  } else if (doors.length < 2 && rooms.length) {
    warnings.push({ sev: 'info', msg: 'ドアが2つ以上あると玄関からの動線（通路幅）を分析できます。' });
  }

  const order = { error: 0, warn: 1, info: 2, ok: 3 };
  warnings.sort((a, b) => order[a.sev] - order[b.sev]);
  return { warnings, paths };
}

function circled(n) {
  return '①②③④⑤⑥⑦⑧⑨⑩'[n - 1] || `(${n})`;
}

// 家具の正面(rear=true で背面)に depth mm の矩形を作る
function frontRect(f, r, depth, rear = false) {
  let [vx, vy] = frontVec(f.rot);
  if (rear) { vx = -vx; vy = -vy; }
  const shrink = 60; // 幅方向は少し縮めて隣接家具との誤検知を防ぐ
  if (vy !== 0) {
    return {
      x: r.x + shrink, w: r.w - shrink * 2,
      y: vy > 0 ? r.y + r.h : r.y - depth, h: depth,
    };
  }
  return {
    y: r.y + shrink, h: r.h - shrink * 2,
    x: vx > 0 ? r.x + r.w : r.x - depth, w: depth,
  };
}

// ドアの開閉軌跡のサンプル点
function swingSamplePoints(o) {
  const pts = [];
  const half = o.width / 2;
  // ヒンジ位置
  const hx = o.orient === 'h' ? (o.hinge ? o.x + half : o.x - half) : o.x;
  const hy = o.orient === 'h' ? o.y : (o.hinge ? o.y + half : o.y - half);
  // 壁方向の単位ベクトル（ヒンジ→反対側）と開き側の法線
  const wall = o.orient === 'h' ? [o.hinge ? -1 : 1, 0] : [0, o.hinge ? -1 : 1];
  const norm = o.orient === 'h' ? [0, o.swing] : [o.swing, 0];
  for (let a = 0; a <= 6; a++) {
    const th = (Math.PI / 2) * (a / 6);
    for (let rr = 0.35; rr <= 1.001; rr += 0.325) {
      const R = o.width * rr;
      pts.push([
        hx + (wall[0] * Math.cos(th) + norm[0] * Math.sin(th)) * R,
        hy + (wall[1] * Math.cos(th) + norm[1] * Math.sin(th)) * R,
      ]);
    }
  }
  return pts;
}

// ---- 通路幅解析（グリッド + 距離変換 + 最大ボトルネック経路） -------------
function buildGrid(rooms, openings, items) {
  const minX = Math.min(...rooms.map(r => r.x)) - 200;
  const minY = Math.min(...rooms.map(r => r.y)) - 200;
  const maxX = Math.max(...rooms.map(r => r.x + r.w)) + 200;
  const maxY = Math.max(...rooms.map(r => r.y + r.h)) + 200;
  const W = Math.ceil((maxX - minX) / CELL);
  const H = Math.ceil((maxY - minY) / CELL);
  const walk = new Uint8Array(W * H);

  const doorRects = openings.filter(o => o.type === 'door').map(o =>
    o.orient === 'h'
      ? { x: o.x - o.width / 2 + 30, y: o.y - 160, w: o.width - 60, h: 320 }
      : { x: o.x - 160, y: o.y - o.width / 2 + 30, w: 320, h: o.width - 60 });

  for (let gy = 0; gy < H; gy++) {
    for (let gx = 0; gx < W; gx++) {
      const px = minX + (gx + 0.5) * CELL;
      const py = minY + (gy + 0.5) * CELL;
      let ok = rooms.some(r =>
        px > r.x + 60 && px < r.x + r.w - 60 && py > r.y + 60 && py < r.y + r.h - 60);
      if (!ok) ok = doorRects.some(d => pointInRect(px, py, d));
      if (ok && items.some(it => pointInRect(px, py, it.r))) ok = false;
      walk[gy * W + gx] = ok ? 1 : 0;
    }
  }

  // 距離変換（チャンファー2パス）: 各セルから最寄りの障害物までの距離 (mm)
  const INF = 1e9;
  const dist = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) dist[i] = walk[i] ? INF : 0;
  const D1 = CELL, D2 = CELL * 1.4142;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (x > 0) dist[i] = Math.min(dist[i], dist[i - 1] + D1);
      if (y > 0) dist[i] = Math.min(dist[i], dist[i - W] + D1);
      if (x > 0 && y > 0) dist[i] = Math.min(dist[i], dist[i - W - 1] + D2);
      if (x < W - 1 && y > 0) dist[i] = Math.min(dist[i], dist[i - W + 1] + D2);
    }
  }
  for (let y = H - 1; y >= 0; y--) {
    for (let x = W - 1; x >= 0; x--) {
      const i = y * W + x;
      if (x < W - 1) dist[i] = Math.min(dist[i], dist[i + 1] + D1);
      if (y < H - 1) dist[i] = Math.min(dist[i], dist[i + W] + D1);
      if (x < W - 1 && y < H - 1) dist[i] = Math.min(dist[i], dist[i + W + 1] + D2);
      if (x > 0 && y < H - 1) dist[i] = Math.min(dist[i], dist[i + W - 1] + D2);
    }
  }

  // 実効クリアランス: ドア開口部の通過セルは経路探索の制約にしない
  // （開口部の奥行き(壁厚)でクリアランスが潰れ、全経路が同値になってしまうため）
  const doorZones = doorRects.map(d => ({ x: d.x - 150, y: d.y - 150, w: d.w + 300, h: d.h + 300 }));
  const eff = new Float32Array(dist);
  for (let gy = 0; gy < H; gy++) {
    for (let gx = 0; gx < W; gx++) {
      const i = gy * W + gx;
      if (!walk[i]) continue;
      const px = minX + (gx + 0.5) * CELL;
      const py = minY + (gy + 0.5) * CELL;
      if (doorZones.some(z => pointInRect(px, py, z))) eff[i] = 1e6;
    }
  }
  return { W, H, minX, minY, walk, dist, eff, doorZones };
}

function doorCells(grid, o) {
  const { W, H, minX, minY, walk } = grid;
  const cands = o.orient === 'h'
    ? [[o.x, o.y - 250], [o.x, o.y + 250], [o.x, o.y]]
    : [[o.x - 250, o.y], [o.x + 250, o.y], [o.x, o.y]];
  const cells = [];
  for (const [px, py] of cands) {
    const gx = Math.floor((px - minX) / CELL);
    const gy = Math.floor((py - minY) / CELL);
    if (gx >= 0 && gy >= 0 && gx < W && gy < H && walk[gy * W + gx]) cells.push(gy * W + gx);
  }
  return cells;
}

// 最小クリアランスを最大化する経路（widest path）
function widestPath(grid, doorA, doorB) {
  const { W, H, minX, minY, walk, dist, eff } = grid;
  const starts = doorCells(grid, doorA);
  const goals = new Set(doorCells(grid, doorB));
  if (!starts.length || !goals.size) return null;

  const best = new Float32Array(W * H).fill(-1);
  const parent = new Int32Array(W * H).fill(-1);
  // 単純な優先度付きキュー（バケットではなく配列ヒープ）
  const heap = []; // [clearance, cell]
  const push = (c, cell) => {
    heap.push([c, cell]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] >= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]]; i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] > heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] > heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
      }
    }
    return top;
  };

  for (const s of starts) { best[s] = eff[s]; push(eff[s], s); }
  let goal = -1;
  while (heap.length) {
    const [c, cell] = pop();
    if (c < best[cell]) continue;
    if (goals.has(cell)) { goal = cell; break; }
    const x = cell % W, y = (cell / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      if (!walk[ni]) continue;
      const nc = Math.min(c, eff[ni]);
      if (nc > best[ni]) { best[ni] = nc; parent[ni] = cell; push(nc, ni); }
    }
  }
  if (goal < 0) return null;

  const pts = [];
  let bottleneck = Infinity, pinch = null;
  let rawBottleneck = Infinity, rawPinch = null;
  for (let cur = goal; cur >= 0; cur = parent[cur]) {
    const x = minX + ((cur % W) + 0.5) * CELL;
    const y = minY + (((cur / W) | 0) + 0.5) * CELL;
    pts.push([x, y]);
    if (dist[cur] < rawBottleneck) { rawBottleneck = dist[cur]; rawPinch = [x, y]; }
    // ドア開口部そのものは通路幅として計測しない（開口部の奥行きで数値が潰れるため）
    const inDoor = grid.doorZones.some(z => pointInRect(x, y, z));
    if (!inDoor && dist[cur] < bottleneck) { bottleneck = dist[cur]; pinch = [x, y]; }
    if (parent[cur] === cur) break;
  }
  // 経路全体がドア開口部の近傍に収まる場合（隣接ドア同士）は通路幅の評価対象外
  const zoneOnly = pinch == null;
  if (zoneOnly) { bottleneck = rawBottleneck; pinch = rawPinch; }
  pts.reverse();
  // 間引き
  const simplified = pts.filter((_, i) => i % 3 === 0 || i === pts.length - 1);
  return { pts: simplified, bottleneck, pinch, zoneOnly };
}
