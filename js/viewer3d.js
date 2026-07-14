// 3Dビューア（Three.js）: 2Dレイアウトから壁・床・家具を立体化
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CATALOG_MAP } from './catalog.js';
import { roomEdges, edgeSegments, WALL_T } from './geometry.js';

const M = 0.001; // mm → m
const WALL_H = 2400, DOOR_H = 2000, SILL = 750, WIN_TOP = 2050;

let renderer, scene, camera, controls, root;
let raf = null;
let fitted = false;

// 外壁の透過表示（既定ON: 中が見える）
let extTransparent = true;
let extWallMatRef = null;
let extWallMeshes = [];

export function isExteriorTransparent() { return extTransparent; }
export function setExteriorTransparent(v) {
  extTransparent = v;
  if (extWallMatRef) applyExtTransparency(extWallMatRef);
  for (const m of extWallMeshes) m.castShadow = !v; // 透過中は影も消す
}

function applyExtTransparency(mat) {
  mat.transparent = extTransparent;
  mat.opacity = extTransparent ? 0.13 : 1;
  mat.depthWrite = !extTransparent;
  mat.needsUpdate = true;
}

// エッジ区間の外側に別の部屋がなければ「外壁」
function segmentIsExterior(room, edge, mid, rooms) {
  const OUT = 160; // 壁厚100mmの少し外側を判定
  let px, py;
  if (edge.horiz) {
    px = mid;
    py = edge.y1 + (Math.abs(edge.y1 - room.y) < 1 ? -OUT : OUT); // 北辺→外は上
  } else {
    px = edge.x1 + (Math.abs(edge.x1 - room.x) < 1 ? -OUT : OUT); // 西辺→外は左
    py = mid;
  }
  return !rooms.some(r => r !== room &&
    px > r.x && px < r.x + r.w && py > r.y && py < r.y + r.h);
}

export function initViewer(canvas) {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xdfe8ee);
  scene.fog = new THREE.Fog(0xdfe8ee, 30, 80);

  camera = new THREE.PerspectiveCamera(50, 1, 0.05, 200);
  camera.position.set(6, 6, 8);

  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI / 2 - 0.03;
  controls.minDistance = 1;
  controls.maxDistance = 40;

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8d949c, 0.85));
  const sun = new THREE.DirectionalLight(0xfff2dd, 1.8);
  sun.position.set(8, 12, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, far: 50 });
  scene.add(sun);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(120, 120),
    new THREE.MeshStandardMaterial({ color: 0xc4ced4, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.03;
  ground.receiveShadow = true;
  scene.add(ground);

  root = new THREE.Group();
  scene.add(root);
}

export function startLoop() {
  if (raf) return;
  const tick = () => {
    raf = requestAnimationFrame(tick);
    controls.update();
    renderer.render(scene, camera);
  };
  tick();
}
export function stopLoop() {
  if (raf) cancelAnimationFrame(raf);
  raf = null;
}

export function resize(w, h) {
  if (!renderer) return;
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}

export function buildScene(state) {
  // 旧シーン破棄
  root.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material?.dispose) o.material.dispose(); });
  root.clear();

  const floorMat = new THREE.MeshStandardMaterial({ color: 0xd8b98e, roughness: 0.85 });
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xf3efe7, roughness: 0.95 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0xa9d3e8, transparent: true, opacity: 0.35, roughness: 0.1 });
  // 外壁用マテリアル（透過トグル対象）
  const extWallMat = new THREE.MeshStandardMaterial({ color: 0xf3efe7, roughness: 0.95 });
  applyExtTransparency(extWallMat);
  extWallMatRef = extWallMat;
  extWallMeshes = [];

  state.rooms.forEach((r, ri) => {
    // 床
    const floor = box(r.w, 80, r.h, floorMat);
    floor.position.set((r.x + r.w / 2) * M, -40 * M, (r.y + r.h / 2) * M);
    floor.receiveShadow = true;
    root.add(floor);

    // 壁（開口部でセグメント分割、共有壁のZファイトを避けるため部屋ごとに微小オフセット）
    const t = WALL_T + ri * 0.6;
    for (const e of roomEdges(r)) {
      for (const seg of edgeSegments(e, state.openings)) {
        const len = seg.b - seg.a;
        if (len <= 5) continue;
        const midAlong = (seg.a + seg.b) / 2;
        const px = e.horiz ? midAlong : e.x1;
        const pz = e.horiz ? e.y1 : midAlong;
        // この区間が外壁なら透過対象マテリアルを使う
        const baseMat = segmentIsExterior(r, e, midAlong, state.rooms) ? extWallMat : wallMat;
        const addWall = (y0, y1, mat = baseMat, thick = t) => {
          const m = box(e.horiz ? len : thick, y1 - y0, e.horiz ? thick : len, mat);
          m.position.set(px * M, ((y0 + y1) / 2) * M, pz * M);
          m.receiveShadow = true;
          if (mat === extWallMat) {
            m.castShadow = !extTransparent;
            extWallMeshes.push(m);
          } else {
            m.castShadow = true;
          }
          root.add(m);
        };
        if (seg.type === 'solid') addWall(0, WALL_H);
        else if (seg.type === 'door') addWall(DOOR_H, WALL_H);
        else { // window
          addWall(0, SILL);
          addWall(WIN_TOP, WALL_H);
          addWall(SILL, WIN_TOP, glassMat, 30);
        }
      }
    }
  });

  for (const f of state.furniture) {
    const c = CATALOG_MAP[f.key];
    const g = buildFurniture(c);
    g.position.set(f.cx * M, 0, f.cy * M);
    g.rotation.y = (-f.rot * Math.PI) / 180;
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    root.add(g);
  }

  if (!fitted && state.rooms.length) {
    fitCamera(state);
    fitted = true;
  }
}

export function refitCamera(state) { fitCamera(state); }

function fitCamera(state) {
  if (!state.rooms.length) return;
  const minX = Math.min(...state.rooms.map(r => r.x));
  const minY = Math.min(...state.rooms.map(r => r.y));
  const maxX = Math.max(...state.rooms.map(r => r.x + r.w));
  const maxY = Math.max(...state.rooms.map(r => r.y + r.h));
  const cx = ((minX + maxX) / 2) * M, cz = ((minY + maxY) / 2) * M;
  const span = Math.max(maxX - minX, maxY - minY) * M;
  camera.position.set(cx + span * 0.65, span * 0.85 + 2, cz + span * 1.05);
  controls.target.set(cx, 0.6, cz);
  controls.update();
}

function box(w, h, d, mat) {
  return new THREE.Mesh(new THREE.BoxGeometry(w * M, h * M, d * M), mat);
}
function mat(color, opts = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...opts });
}

// 家具はローカル原点=底面中心、正面 = +Z 方向
function buildFurniture(c) {
  const g = new THREE.Group();
  const col = new THREE.Color(c.color);
  const add = (m, x, y, z) => { m.position.set(x * M, y * M, z * M); g.add(m); return m; };
  const W = c.w, D = c.d, H = c.h;

  switch (c.kind) {
    case 'fridge': {
      add(box(W, H, D, mat(col, { roughness: 0.35, metalness: 0.35 })), 0, H / 2, 0);
      add(box(W + 6, 24, D + 6, mat(0x66707a)), 0, H * 0.62, 0); // 冷凍/冷蔵の境目
      add(box(30, H * 0.3, 30, mat(0x66707a)), -W * 0.35, H * 0.75, D / 2);
      break;
    }
    case 'washer': {
      add(box(W, H, D, mat(col, { roughness: 0.4 })), 0, H / 2, 0);
      const lid = new THREE.Mesh(new THREE.CylinderGeometry(W * 0.32 * M, W * 0.32 * M, 20 * M, 24), mat(0x7d8b96));
      add(lid, 0, H + 8, 0);
      break;
    }
    case 'tv': {
      const standH = 450;
      add(box(W, standH, D, mat(0x5a4634)), 0, standH / 2, 0);
      const scrW = c.screenH * 16 / 9;
      add(box(scrW, c.screenH, 55, mat(0x14171c, { roughness: 0.25 })), 0, standH + c.screenH / 2 + 40, 0);
      break;
    }
    case 'bed': {
      add(box(W, 250, D, mat(0x8a6f4d)), 0, 125, 0);
      add(box(W - 60, 200, D - 60, mat(0xf2ede2)), 0, 350, 0);
      add(box(W - 300, 90, 350, mat(0xffffff)), 0, 500, -D / 2 + 280);
      break;
    }
    case 'table': case 'lowtable': case 'desk': {
      const topT = 35;
      add(box(W, topT, D, mat(col)), 0, H - topT / 2, 0);
      const legMat = mat(new THREE.Color(col).multiplyScalar(0.75));
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        add(box(50, H - topT, 50, legMat), sx * (W / 2 - 60), (H - topT) / 2, sz * (D / 2 - 60));
      }
      break;
    }
    case 'chair': {
      const seatH = 430;
      add(box(W, 60, D, mat(col)), 0, seatH, 0);
      const legMat = mat(new THREE.Color(col).multiplyScalar(0.7));
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        add(box(40, seatH, 40, legMat), sx * (W / 2 - 40), seatH / 2, sz * (D / 2 - 40));
      }
      add(box(W, H - seatH, 50, mat(col)), 0, (H + seatH) / 2, -D / 2 + 25); // 背もたれ(背面=-Z)
      break;
    }
    case 'sofa': {
      add(box(W, 380, D, mat(col)), 0, 190, 0);
      add(box(W, H - 380, 220, mat(col)), 0, (H + 380) / 2, -D / 2 + 110);
      const armMat = mat(new THREE.Color(col).multiplyScalar(0.85));
      add(box(160, 620, D, armMat), -W / 2 + 80, 310, 0);
      add(box(160, 620, D, armMat), W / 2 - 80, 310, 0);
      add(box(W - 340, 140, D - 260, mat(0xf5f2ea)), 0, 450, 60); // クッション
      break;
    }
    case 'shelf': {
      add(box(W, H, D, mat(col)), 0, H / 2, 0);
      const shelfMat = mat(new THREE.Color(col).multiplyScalar(0.65));
      for (let i = 1; i <= 3; i++) add(box(W - 60, 25, 20, shelfMat), 0, (H / 4) * i, D / 2);
      break;
    }
    case 'kitchen': {
      add(box(W, H - 40, D, mat(col)), 0, (H - 40) / 2, 0);
      add(box(W, 40, D, mat(0x9aa5ad, { roughness: 0.3, metalness: 0.3 })), 0, H - 20, 0);
      add(box(W * 0.3, 12, D * 0.5, mat(0xcfd8dd, { metalness: 0.6, roughness: 0.25 })), -W * 0.25, H + 2, 0);
      break;
    }
    default:
      add(box(W, H, D, mat(col)), 0, H / 2, 0);
  }
  return g;
}
