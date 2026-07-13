// 壁・開口部の幾何ヘルパー（単位: mm、壁厚 100mm を部屋境界線の中心に配置）
export const WALL_T = 100;

export function roomEdges(r) {
  return [
    { x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y, horiz: true, side: 'N' },
    { x1: r.x, y1: r.y + r.h, x2: r.x + r.w, y2: r.y + r.h, horiz: true, side: 'S' },
    { x1: r.x, y1: r.y, x2: r.x, y2: r.y + r.h, horiz: false, side: 'W' },
    { x1: r.x + r.w, y1: r.y, x2: r.x + r.w, y2: r.y + r.h, horiz: false, side: 'E' },
  ];
}

export function openingsOnEdge(edge, openings) {
  return openings.filter(o => {
    if (o.orient !== (edge.horiz ? 'h' : 'v')) return false;
    if (edge.horiz) {
      return Math.abs(o.y - edge.y1) <= 150 &&
        o.x + o.width / 2 > edge.x1 + 1 && o.x - o.width / 2 < edge.x2 - 1;
    }
    return Math.abs(o.x - edge.x1) <= 150 &&
      o.y + o.width / 2 > edge.y1 + 1 && o.y - o.width / 2 < edge.y2 - 1;
  });
}

// エッジを開口部で分割し [{a, b, type:'solid'|'door'|'window'}] を返す（a,b はエッジ方向の座標）
export function edgeSegments(edge, openings) {
  const lo = edge.horiz ? edge.x1 : edge.y1;
  const hi = edge.horiz ? edge.x2 : edge.y2;
  const ons = openingsOnEdge(edge, openings)
    .map(o => {
      const c = edge.horiz ? o.x : o.y;
      return { a: Math.max(lo, c - o.width / 2), b: Math.min(hi, c + o.width / 2), type: o.type };
    })
    .filter(o => o.b > o.a)
    .sort((p, q) => p.a - q.a);
  const segs = [];
  let cur = lo;
  for (const o of ons) {
    if (o.a > cur) segs.push({ a: cur, b: o.a, type: 'solid' });
    const a = Math.max(cur, o.a);
    if (o.b > a) segs.push({ a, b: o.b, type: o.type });
    cur = Math.max(cur, o.b);
  }
  if (cur < hi) segs.push({ a: cur, b: hi, type: 'solid' });
  return segs;
}

// エッジ上の区間 [a,b] を壁帯の矩形にする
export function segRect(edge, a, b) {
  return edge.horiz
    ? { x: a, y: edge.y1 - WALL_T / 2, w: b - a, h: WALL_T }
    : { x: edge.x1 - WALL_T / 2, y: a, w: WALL_T, h: b - a };
}

export function rectsIntersect(a, b, eps = 1) {
  return a.x + eps < b.x + b.w && b.x + eps < a.x + a.w &&
    a.y + eps < b.y + b.h && b.y + eps < a.y + a.h;
}

export function pointInRect(px, py, r) {
  return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}

// 全部屋の solid 壁矩形（ドア・窓の開口は除く）。ドアのみ除きたい場合は includeWindows=true
export function collectSolidWallRects(rooms, openings, includeWindows = true) {
  const rects = [];
  for (const r of rooms) {
    for (const e of roomEdges(r)) {
      for (const s of edgeSegments(e, openings)) {
        if (s.type === 'solid' || (includeWindows && s.type === 'window')) {
          rects.push(segRect(e, s.a, s.b));
        }
      }
    }
  }
  return rects;
}

// クリック位置から最も近い部屋エッジを探す（開口部の配置用）
export function nearestEdge(rooms, px, py, maxDist = 300) {
  let best = null;
  for (const r of rooms) {
    for (const e of roomEdges(r)) {
      let d, pos;
      if (e.horiz) {
        if (px < e.x1 - maxDist || px > e.x2 + maxDist) continue;
        d = Math.abs(py - e.y1);
        pos = Math.min(Math.max(px, e.x1), e.x2);
      } else {
        if (py < e.y1 - maxDist || py > e.y2 + maxDist) continue;
        d = Math.abs(px - e.x1);
        pos = Math.min(Math.max(py, e.y1), e.y2);
      }
      if (d <= maxDist && (!best || d < best.d)) best = { edge: e, d, pos };
    }
  }
  return best;
}
