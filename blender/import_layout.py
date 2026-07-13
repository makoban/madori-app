# -*- coding: utf-8 -*-
"""間取りシミュレーターの layout.json を Blender に取り込むスクリプト。

使い方:
  1. アプリの「JSON書き出し」で layout.json を保存
  2. Blender の Scripting タブでこのファイルを開く
  3. LAYOUT_PATH を layout.json の場所に書き換えて実行 (Alt+P)

壁・床・ドア・窓・家具（実寸）が「Madori」コレクションに生成されます。
単位: Blender 1unit = 1m
"""
import bpy
import json
import math
import os

LAYOUT_PATH = globals().get("MADORI_LAYOUT") or os.path.join(
    os.path.dirname(bpy.data.filepath) or os.path.expanduser("~"), "layout.json")

M = 0.001  # mm -> m
WALL_T = 100
WALL_H = 2400
DOOR_H = 2000
SILL = 750
WIN_TOP = 2050

# アプリ側と同じ家具カタログ (mm)
CATALOG = {
    "fridge":   dict(label="冷蔵庫", w=650, d=700, h=1820, color=(0.62, 0.70, 0.75)),
    "washer":   dict(label="洗濯機", w=600, d=650, h=1050, color=(0.88, 0.92, 0.94)),
    "tv55":     dict(label="テレビ55", w=1500, d=420, h=1230, color=(0.15, 0.16, 0.18)),
    "tv43":     dict(label="テレビ43", w=1200, d=420, h=1050, color=(0.15, 0.16, 0.18)),
    "bedS":     dict(label="ベッドS", w=970, d=1950, h=450, color=(0.80, 0.72, 0.56)),
    "bedSD":    dict(label="ベッドSD", w=1200, d=1950, h=450, color=(0.80, 0.72, 0.56)),
    "bedD":     dict(label="ベッドD", w=1400, d=1950, h=450, color=(0.80, 0.72, 0.56)),
    "tableD":   dict(label="テーブル", w=1350, d=800, h=720, color=(0.72, 0.55, 0.37)),
    "chair":    dict(label="椅子", w=450, d=500, h=800, color=(0.79, 0.64, 0.44)),
    "sofa":     dict(label="ソファ", w=1600, d=850, h=800, color=(0.56, 0.64, 0.72)),
    "lowtable": dict(label="ローテーブル", w=1000, d=500, h=400, color=(0.78, 0.63, 0.43)),
    "desk":     dict(label="デスク", w=1200, d=600, h=720, color=(0.66, 0.52, 0.42)),
    "shelf":    dict(label="収納棚", w=900, d=400, h=1800, color=(0.61, 0.52, 0.41)),
    "kitchen":  dict(label="キッチン", w=2100, d=650, h=850, color=(0.87, 0.89, 0.90)),
}


def make_material(name, color, alpha=1.0, metallic=0.0, roughness=0.8):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        try:
            mat.blend_method = "BLEND"  # Blender 4.2以降では無い場合がある
        except AttributeError:
            pass
    return mat


def add_box(name, cx, cy, z0, z1, sx, sy, mat, coll):
    """cx,cy: 中心(mm, 2D座標系 y=奥行き), z0-z1: 高さ範囲(mm), sx,sy: サイズ(mm)"""
    bpy.ops.mesh.primitive_cube_add(size=1)
    ob = bpy.context.active_object
    ob.name = name
    ob.scale = (sx * M, sy * M, (z1 - z0) * M)
    # 2D の y+ を Blender の -Y に対応させる（上から見た向きが一致する）
    ob.location = (cx * M, -cy * M, (z0 + z1) / 2 * M)
    ob.data.materials.append(mat)
    for c in ob.users_collection:
        c.objects.unlink(ob)
    coll.objects.link(ob)
    return ob


def room_edges(r):
    return [
        dict(x1=r["x"], y1=r["y"], x2=r["x"] + r["w"], y2=r["y"], horiz=True),
        dict(x1=r["x"], y1=r["y"] + r["h"], x2=r["x"] + r["w"], y2=r["y"] + r["h"], horiz=True),
        dict(x1=r["x"], y1=r["y"], x2=r["x"], y2=r["y"] + r["h"], horiz=False),
        dict(x1=r["x"] + r["w"], y1=r["y"], x2=r["x"] + r["w"], y2=r["y"] + r["h"], horiz=False),
    ]


def edge_segments(edge, openings):
    lo = edge["x1"] if edge["horiz"] else edge["y1"]
    hi = edge["x2"] if edge["horiz"] else edge["y2"]
    ons = []
    for o in openings:
        if o["orient"] != ("h" if edge["horiz"] else "v"):
            continue
        if edge["horiz"]:
            if abs(o["y"] - edge["y1"]) > 150:
                continue
            c = o["x"]
        else:
            if abs(o["x"] - edge["x1"]) > 150:
                continue
            c = o["y"]
        a, b = max(lo, c - o["width"] / 2), min(hi, c + o["width"] / 2)
        if b > a:
            ons.append(dict(a=a, b=b, type=o["type"]))
    ons.sort(key=lambda s: s["a"])
    segs, cur = [], lo
    for o in ons:
        if o["a"] > cur:
            segs.append(dict(a=cur, b=o["a"], type="solid"))
        a = max(cur, o["a"])
        if o["b"] > a:
            segs.append(dict(a=a, b=o["b"], type=o["type"]))
        cur = max(cur, o["b"])
    if cur < hi:
        segs.append(dict(a=cur, b=hi, type="solid"))
    return segs


def build_furniture(f, cat, coll, mats):
    c = CATALOG[f["key"]]
    kind = f["key"]
    W, D, H = c["w"], c["d"], c["h"]
    cx, cy = f["cx"], f["cy"]
    rot = math.radians(f["rot"])
    mat = mats.setdefault(f["key"], make_material("F_" + f["key"], c["color"]))

    parts = []
    if kind.startswith("bed"):
        parts.append(("frame", 0, 0, 0, 250, W, D, make_material("BedFrame", (0.45, 0.35, 0.24))))
        parts.append(("mattress", 0, 0, 250, 450, W - 60, D - 60, make_material("Mattress", (0.93, 0.91, 0.86))))
        parts.append(("pillow", 0, -D / 2 + 280, 450, 540, W - 300, 350, make_material("Pillow", (1, 1, 1))))
    elif kind.startswith("tv"):
        scr_h = 680 if kind == "tv55" else 540
        parts.append(("stand", 0, 0, 0, 450, W, D, make_material("TVStand", (0.30, 0.23, 0.17))))
        parts.append(("screen", 0, 0, 490, 490 + scr_h, scr_h * 16 / 9, 55, make_material("TVScreen", (0.05, 0.05, 0.06), roughness=0.2)))
    elif kind in ("tableD", "lowtable", "desk"):
        top_t = 35
        parts.append(("top", 0, 0, H - top_t, H, W, D, mat))
        for sx_, sy_ in ((-1, -1), (1, -1), (-1, 1), (1, 1)):
            parts.append(("leg", sx_ * (W / 2 - 60), sy_ * (D / 2 - 60), 0, H - top_t, 50, 50, mat))
    elif kind == "chair":
        seat = 430
        parts.append(("seat", 0, 0, seat - 60, seat, W, D, mat))
        parts.append(("back", 0, -D / 2 + 25, seat, H, W, 50, mat))
        for sx_, sy_ in ((-1, -1), (1, -1), (-1, 1), (1, 1)):
            parts.append(("leg", sx_ * (W / 2 - 40), sy_ * (D / 2 - 40), 0, seat - 60, 40, 40, mat))
    elif kind == "sofa":
        parts.append(("base", 0, 0, 0, 380, W, D, mat))
        parts.append(("back", 0, -D / 2 + 110, 380, H, W, 220, mat))
        parts.append(("armL", -W / 2 + 80, 0, 0, 620, 160, D, mat))
        parts.append(("armR", W / 2 - 80, 0, 0, 620, 160, D, mat))
    else:
        parts.append(("body", 0, 0, 0, H, W, D, mat))

    cos, sin = math.cos(rot), math.sin(rot)
    for name, lx, ly, z0, z1, sx, sy, pmat in parts:
        # ローカル→ワールド回転（2D画面系: 時計回り）
        wx = cx + lx * cos - ly * sin
        wy = cy + lx * sin + ly * cos
        rsx, rsy = (sy, sx) if f["rot"] % 180 == 90 else (sx, sy)
        if f["rot"] % 90 != 0:
            rsx, rsy = sx, sy
        ob = add_box(f'{c["label"]}_{name}', wx, wy, z0, z1, rsx, rsy, pmat, coll)
        if f["rot"] % 90 != 0:
            ob.rotation_euler[2] = -rot


def main():
    if not os.path.exists(LAYOUT_PATH):
        raise FileNotFoundError(f"layout.json が見つかりません: {LAYOUT_PATH}\nLAYOUT_PATH を書き換えてください。")
    with open(LAYOUT_PATH, encoding="utf-8") as fp:
        data = json.load(fp)

    # コレクション準備
    coll = bpy.data.collections.get("Madori")
    if coll:
        for ob in list(coll.objects):
            bpy.data.objects.remove(ob, do_unlink=True)
    else:
        coll = bpy.data.collections.new("Madori")
        bpy.context.scene.collection.children.link(coll)

    wall_mat = make_material("Wall", (0.93, 0.91, 0.87))
    floor_mat = make_material("Floor", (0.78, 0.63, 0.45), roughness=0.6)
    glass_mat = make_material("Glass", (0.66, 0.83, 0.91), alpha=0.35, roughness=0.1)

    openings = data.get("openings", [])
    for i, r in enumerate(data.get("rooms", [])):
        add_box(f'床_{r.get("name", i)}', r["x"] + r["w"] / 2, r["y"] + r["h"] / 2, -80, 0, r["w"], r["h"], floor_mat, coll)
        t = WALL_T + i * 0.6
        for e in room_edges(r):
            for s in edge_segments(e, openings):
                ln = s["b"] - s["a"]
                if ln <= 5:
                    continue
                mid = (s["a"] + s["b"]) / 2
                px = mid if e["horiz"] else e["x1"]
                py = e["y1"] if e["horiz"] else mid
                sx = ln if e["horiz"] else t
                sy = t if e["horiz"] else ln

                def wall(z0, z1, mat=wall_mat, thick=None):
                    tx = sx if thick is None or e["horiz"] is False else sx
                    add_box("壁", px, py, z0, z1,
                            (ln if e["horiz"] else (thick or t)),
                            ((thick or t) if e["horiz"] else ln), mat, coll)

                if s["type"] == "solid":
                    wall(0, WALL_H)
                elif s["type"] == "door":
                    wall(DOOR_H, WALL_H)
                else:
                    wall(0, SILL)
                    wall(WIN_TOP, WALL_H)
                    wall(SILL, WIN_TOP, glass_mat, 30)

    mats = {}
    for f in data.get("furniture", []):
        if f["key"] in CATALOG:
            build_furniture(f, CATALOG, coll, mats)

    # ライトとカメラ
    if "MadoriSun" not in bpy.data.objects:
        bpy.ops.object.light_add(type="SUN", location=(5, -5, 8))
        sun = bpy.context.active_object
        sun.name = "MadoriSun"
        sun.data.energy = 3.0
        sun.rotation_euler = (math.radians(50), 0, math.radians(30))

    print("間取りの取り込みが完了しました:", LAYOUT_PATH)


main()
