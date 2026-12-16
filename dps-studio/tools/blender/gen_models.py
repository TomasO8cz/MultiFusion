"""Parametric 3D models of electronic components for DPS Studio.

Run headless:   blender -b -P tools/blender/gen_models.py -- plan.json out.glb

plan.json is produced by tools/gen-models.mjs from the user's Fusion libraries: one spec per
distinct footprint (pad positions + sizes, silkscreen outline, reference prefix). Every spec becomes
one object in the GLB. Coordinates (in Blender): millimetres, Z up (the GLB is standard glTF Y-up; glTF (x,y,z) = Blender (x,z,-y)), board top surface at z = 0, package origin
at the footprint origin - so the app only has to rotate/translate the model like the footprint.
Leads always end exactly at the library's pads.
"""
import json
import math
import sys

import bpy

# ------------------------------------------------------------------ materials
COL = {
    "lead": "#c9ccd1", "gold": "#d4af37", "black": "#1e2024", "dark": "#2b2d31", "grey": "#6f7782",
    "ceramic": "#c8a35a", "resist": "#d9b97a", "blue": "#1a3d73", "silver": "#aeb4bc", "red": "#d83b3b",
    "green": "#2c8f4e", "tant": "#d99a2b", "film": "#d9a43b", "white": "#e8e6df", "epoxy": "#8c5a2b",
    "ledbody": "#e8453c", "stripe": "#d9d9d9", "ind": "#6b4a2b",
}
_mats = {}


def mat(name):
    if name not in _mats:
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        h = COL[name].lstrip("#")
        lin = [((int(h[i:i + 2], 16) / 255.0) ** 2.2) for i in (0, 2, 4)]
        bsdf = m.node_tree.nodes["Principled BSDF"]
        bsdf.inputs["Base Color"].default_value = (*lin, 1.0)
        bsdf.inputs["Metallic"].default_value = 0.9 if name in ("lead", "gold", "silver") else 0.0
        bsdf.inputs["Roughness"].default_value = 0.35 if name in ("lead", "gold", "silver") else 0.6
        _mats[name] = m
    return _mats[name]


# ------------------------------------------------------------------ mesh builder
class Mesh:
    def __init__(self):
        self.v, self.f, self.m = [], [], []

    def quad(self, a, b, c, d, mt):
        i = len(self.v)
        self.v += [a, b, c, d]
        self.f.append((i, i + 1, i + 2, i + 3))
        self.m.append(mt)

    def tri(self, a, b, c, mt):
        i = len(self.v)
        self.v += [a, b, c]
        self.f.append((i, i + 1, i + 2))
        self.m.append(mt)

    def poly(self, pts, mt):
        i = len(self.v)
        self.v += list(pts)
        self.f.append(tuple(range(i, i + len(pts))))
        self.m.append(mt)

    # --- primitives
    def box(self, x1, y1, z1, x2, y2, z2, mt):
        a = (x1, y1, z1); b = (x2, y1, z1); c = (x2, y2, z1); d = (x1, y2, z1)
        e = (x1, y1, z2); f = (x2, y1, z2); g = (x2, y2, z2); h = (x1, y2, z2)
        for q in ((a, d, c, b), (e, f, g, h), (a, b, f, e), (b, c, g, f), (c, d, h, g), (d, a, e, h)):
            self.quad(*q, mt)

    def prism(self, pts2, z0, z1, mt, zt_scale=1.0, cap=True):
        """Extrude a convex 2D polygon (CCW); the top ring can be shrunk (zt_scale) around its centroid."""
        n = len(pts2)
        cx = sum(p[0] for p in pts2) / n
        cy = sum(p[1] for p in pts2) / n
        bot = [(x, y, z0) for x, y in pts2]
        top = [(cx + (x - cx) * zt_scale, cy + (y - cy) * zt_scale, z1) for x, y in pts2]
        for i in range(n):
            j = (i + 1) % n
            self.quad(bot[i], bot[j], top[j], top[i], mt)
        if cap:
            self.poly(top, mt)
            self.poly(list(reversed(bot)), mt)

    def cyl(self, cx, cy, z0, z1, r, mt, n=16, rt=None, cap=True):
        rt = r if rt is None else rt
        ring = lambda rr, z: [(cx + rr * math.cos(2 * math.pi * i / n), cy + rr * math.sin(2 * math.pi * i / n), z) for i in range(n)]
        b, t = ring(r, z0), ring(rt, z1)
        for i in range(n):
            j = (i + 1) % n
            self.quad(b[i], b[j], t[j], t[i], mt)
        if cap and rt > 0:
            self.poly(t, mt)
        if cap:
            self.poly(list(reversed(b)), mt)

    def tube(self, p0, p1, r, mt, n=6):
        """Cylinder (n-gon prism) between two 3D points."""
        d = [p1[i] - p0[i] for i in range(3)]
        L = math.sqrt(sum(x * x for x in d))
        if L < 1e-6:
            return
        d = [x / L for x in d]
        ref = (1, 0, 0) if abs(d[0]) < 0.9 else (0, 1, 0)
        u = _cross(d, ref); un = math.sqrt(sum(x * x for x in u)); u = [x / un for x in u]
        w = _cross(d, u)
        ring = lambda p: [tuple(p[k] + r * (math.cos(2 * math.pi * i / n) * u[k] + math.sin(2 * math.pi * i / n) * w[k]) for k in range(3)) for i in range(n)]
        a, b = ring(p0), ring(p1)
        for i in range(n):
            j = (i + 1) % n
            self.quad(a[i], a[j], b[j], b[i], mt)
        self.poly(b, mt)
        self.poly(list(reversed(a)), mt)

    def path(self, pts, r, mt, n=6):
        for a, b in zip(pts, pts[1:]):
            self.tube(a, b, r, mt, n)

    def dome(self, cx, cy, z0, r, h, mt, n=16, rings=4):
        prev = [(cx + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n), z0) for i in range(n)]
        for k in range(1, rings + 1):
            a = (math.pi / 2) * k / rings
            rr, zz = r * math.cos(a), z0 + h * math.sin(a)
            cur = [(cx + rr * math.cos(2 * math.pi * i / n), cy + rr * math.sin(2 * math.pi * i / n), zz) for i in range(n)]
            for i in range(n):
                j = (i + 1) % n
                if rr < 1e-6:
                    self.tri(prev[i], prev[j], cur[0], mt)
                else:
                    self.quad(prev[i], prev[j], cur[j], cur[i], mt)
            prev = cur

    def transformed(self, f):
        o = Mesh()
        o.v = [f(p) for p in self.v]
        o.f, o.m = list(self.f), list(self.m)
        return o


def _cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def circle_pts(cx, cy, r, n=16, a0=0.0):
    return [(cx + r * math.cos(a0 + 2 * math.pi * i / n), cy + r * math.sin(a0 + 2 * math.pi * i / n)) for i in range(n)]


# ------------------------------------------------------------------ helpers on a spec
TH = 1.6  # board thickness (leads reach through it)


class S:
    def __init__(self, spec):
        self.s = spec
        self.pads = [dict(x=p[0], y=p[1], w=p[2], h=p[3], d=p[4], smd=bool(p[5])) for p in spec["pads"]]
        xs = [p["x"] for p in self.pads]; ys = [p["y"] for p in self.pads]
        self.minx, self.maxx, self.miny, self.maxy = min(xs), max(xs), min(ys), max(ys)
        self.cx, self.cy = (self.minx + self.maxx) / 2, (self.miny + self.maxy) / 2
        self.body = spec.get("body")
        self.pre = spec.get("pre", "")
        self.hh = spec.get("hh")

    @property
    def bw(self):
        return (self.body[2] - self.body[0]) if self.body else 0

    @property
    def bh(self):
        return (self.body[3] - self.body[1]) if self.body else 0

    @property
    def bc(self):
        return ((self.body[0] + self.body[2]) / 2, (self.body[1] + self.body[3]) / 2) if self.body else (self.cx, self.cy)


def through_leads(m, S_, ztop, r=0.25, only=None):
    for p in S_.pads:
        if p["smd"]:
            continue
        m.tube((p["x"], p["y"], -TH - 1.2), (p["x"], p["y"], ztop), r, mat("lead"), 6)


def axis_of(S_):
    """Unit vector along the two furthest pads, and its angle."""
    best = (0, 0)
    for a in S_.pads:
        for b in S_.pads:
            d = math.hypot(a["x"] - b["x"], a["y"] - b["y"])
            if d > best[0]:
                best = (d, math.atan2(b["y"] - a["y"], b["x"] - a["x"]))
    return best


# ------------------------------------------------------------------ families
def f_chip(S_, m):
    a, b = S_.pads[0], S_.pads[1]
    d = math.hypot(b["x"] - a["x"], b["y"] - a["y"])
    ang = math.atan2(b["y"] - a["y"], b["x"] - a["x"])
    pl = a["w"] if abs(math.cos(ang)) > 0.7 else a["h"]
    pw = a["h"] if abs(math.cos(ang)) > 0.7 else a["w"]
    L = max(0.5, d + 0.3 * pl) if d > pl * 0.8 else max(0.5, d)
    L = min(L, d + pl * 0.6)
    W = max(0.3, pw * 0.85)
    H = max(0.3, min(W * 0.75, 2.6))
    pre = S_.pre
    body = {"R": "black", "C": "ceramic", "L": "ind", "D": "black"}.get(pre, "ceramic")
    if pre == "C" and L > 3.0:
        body = "tant"
    if pre == "R":
        H = max(0.3, W * 0.5)
    cap = max(0.18, L * 0.14)
    t = Mesh()
    t.box(-L / 2, -W / 2, 0.02, L / 2, W / 2, 0.02 + H, mat(body))
    t.box(-L / 2, -W / 2, 0.02, -L / 2 + cap, W / 2, 0.02 + H, mat("silver"))
    t.box(L / 2 - cap, -W / 2, 0.02, L / 2, W / 2, 0.02 + H, mat("silver"))
    c, s = math.cos(ang), math.sin(ang)
    mx, my = (a["x"] + b["x"]) / 2, (a["y"] + b["y"]) / 2
    return t.transformed(lambda p: (mx + p[0] * c - p[1] * s, my + p[0] * s + p[1] * c, p[2]))


def f_melf(S_, m):
    a, b = S_.pads[0], S_.pads[1]
    d = math.hypot(b["x"] - a["x"], b["y"] - a["y"])
    ang = math.atan2(b["y"] - a["y"], b["x"] - a["x"])
    pl = a["w"] if abs(math.cos(ang)) > 0.7 else a["h"]
    pw = a["h"] if abs(math.cos(ang)) > 0.7 else a["w"]
    L = max(1.0, d + 0.1 * pl)
    D = max(0.8, min(pw * 0.9, L * 0.45))
    body = "black" if S_.pre == "D" else "resist"
    t = Mesh()
    r = D / 2
    n = 14
    z = 0.02 + r
    cap = max(0.2, L * 0.12)
    t.tube((-L / 2, 0, z), (L / 2, 0, z), r, mat(body), n)
    t.tube((-L / 2, 0, z), (-L / 2 + cap, 0, z), r * 1.02, mat("silver"), n)
    t.tube((L / 2 - cap, 0, z), (L / 2, 0, z), r * 1.02, mat("silver"), n)
    if S_.pre == "D":
        t.tube((L / 2 - cap * 1.7, 0, z), (L / 2 - cap * 1.2, 0, z), r * 1.03, mat("stripe"), n)
    c, s = math.cos(ang), math.sin(ang)
    mx, my = (a["x"] + b["x"]) / 2, (a["y"] + b["y"]) / 2
    return t.transformed(lambda p: (mx + p[0] * c - p[1] * s, my + p[0] * s + p[1] * c, p[2]))


def f_smdiode(S_, m):
    a, b = S_.pads[0], S_.pads[1]
    d = math.hypot(b["x"] - a["x"], b["y"] - a["y"])
    ang = math.atan2(b["y"] - a["y"], b["x"] - a["x"])
    pw = a["h"] if abs(math.cos(ang)) > 0.7 else a["w"]
    L = d * 0.82
    W = pw * 0.8
    H = max(1.0, W * 0.5)
    t = Mesh()
    t.box(-L / 2, -W / 2, 0.15, L / 2, W / 2, 0.15 + H, mat("black"))
    t.box(L / 2 - L * 0.1, -W / 2 - 0.01, 0.15, L / 2 - L * 0.04, W / 2 + 0.01, 0.15 + H + 0.01, mat("stripe"))
    for sgn in (-1, 1):
        t.box(sgn * L / 2 if sgn > 0 else -L / 2 - (d - L) * 0.45, -W * 0.4, 0.02, sgn * (d / 2 + a["w" if abs(math.cos(ang)) > 0.7 else "h"] * 0.25) if True else 0, W * 0.4, 0.3, mat("lead")) if False else None
    t.box(-d / 2 - 0.1, -W * 0.45, 0.02, -L / 2 + 0.05, W * 0.45, 0.35, mat("lead"))
    t.box(L / 2 - 0.05, -W * 0.45, 0.02, d / 2 + 0.1, W * 0.45, 0.35, mat("lead"))
    c, s = math.cos(ang), math.sin(ang)
    mx, my = (a["x"] + b["x"]) / 2, (a["y"] + b["y"]) / 2
    return t.transformed(lambda p: (mx + p[0] * c - p[1] * s, my + p[0] * s + p[1] * c, p[2]))


def f_gull(S_, m):
    pads = S_.pads
    nx = len(set(round(p["x"], 1) for p in pads))
    ny = len(set(round(p["y"], 1) for p in pads))
    horiz = nx > ny or (nx == ny and (S_.maxx - S_.minx) >= (S_.maxy - S_.miny))
    A = (lambda p: p["x"]) if horiz else (lambda p: p["y"])
    P = (lambda p: p["y"]) if horiz else (lambda p: p["x"])
    plen = (lambda p: p["h"]) if horiz else (lambda p: p["w"])   # pad size across rows
    pwid = (lambda p: p["w"]) if horiz else (lambda p: p["h"])
    mid = (min(P(p) for p in pads) + max(P(p) for p in pads)) / 2
    big = [p for p in pads if p["w"] * p["h"] > 5.0]
    small = [p for p in pads if p not in big]
    if not small or len(set(-1 if P(p) < mid else 1 for p in pads)) < 2:
        return f_box(S_, m)
    along = sorted(set(round(A(p), 2) for p in small))
    pitch = min([b - a for a, b in zip(along, along[1:]) if b - a > 0.2] or [1.27])
    a0, a1 = min(A(p) for p in small), max(A(p) for p in small)
    length = (a1 - a0) + 0.6 * pitch
    n = len(pads)
    H = 1.0 if n <= 6 else (1.75 if n <= 16 else 2.4)
    t = Mesh()
    ac = (a0 + a1) / 2

    def xy(a, p):
        return (a, p) if horiz else (p, a)

    def rect(a_lo, a_hi, p_lo, p_hi, z0, z1, col, k=1.0):
        pts = [xy(a_lo, p_lo), xy(a_hi, p_lo), xy(a_hi, p_hi), xy(a_lo, p_hi)]
        if not horiz:
            pts = [pts[0], pts[3], pts[2], pts[1]]
        t.prism(pts, z0, z1, mat(col), k)

    if big:
        bp = big[0]
        sg_big = 1 if P(bp) > mid else -1
        s_in = min(sg_big * (P(p) - mid) * -1 - plen(p) / 2 for p in small)  # inner edge of small pads, measured toward the tab
        s_edge = [(P(p) + (plen(p) / 2) * sg_big) for p in small]
        small_inner = (max(s_edge) if sg_big > 0 else min(s_edge))
        far = P(bp) + sg_big * plen(bp) / 2 * 0.92
        p_lo, p_hi = sorted((small_inner + sg_big * 0.1, far))
        length = max(length, min(pwid(bp) * 1.3, length + 3))
        H = 1.8 if n <= 4 else H
        rect(ac - length / 2, ac + length / 2, p_lo, p_hi, 0.25, 0.25 + H, "black", 0.95)
        # metal tab (pad area) lies on the board under the body
        t.box(*(xy(A(bp) - pwid(bp) / 2 * 0.9, P(bp) - plen(bp) / 2 * 0.9) + (0.0,)), *(xy(A(bp) + pwid(bp) / 2 * 0.9, P(bp) + plen(bp) / 2 * 0.9) + (0.25,)), mat("lead")) if False else None
        x1_, y1_ = xy(A(bp) - pwid(bp) / 2 * 0.9, P(bp) - plen(bp) / 2 * 0.9)
        x2_, y2_ = xy(A(bp) + pwid(bp) / 2 * 0.9, P(bp) + plen(bp) / 2 * 0.9)
        t.box(min(x1_, x2_), min(y1_, y2_), 0.0, max(x1_, x2_), max(y1_, y2_), 0.22, mat("lead"))
        edge_side = {sg: (p_lo if sg < 0 else p_hi) for sg in (-1, 1)}
    else:
        inner = {}
        for sg in (-1, 1):
            ps = [p for p in small if (P(p) < mid) == (sg < 0)]
            if ps:
                inner[sg] = min(sg * (P(p) - mid) - plen(p) / 2 for p in ps)
        inn = min(inner.values()) if inner else 1.0
        bodyw = max(0.8, min(2 * max(0.55, inn + plen(small[0]) * 0.45), 12))
        rect(ac - length / 2, ac + length / 2, mid - bodyw / 2, mid + bodyw / 2, 0.25, 0.25 + H, "black", 0.94)
        edge_side = {-1: mid - bodyw / 2, 1: mid + bodyw / 2}
        p1 = S_.s["p1"]
        dp = (p1[0], p1[1])
        px, py = xy(A(dict(x=dp[0], y=dp[1])) * 0.55 + ac * 0.45, mid + (P(dict(x=dp[0], y=dp[1])) - mid) * 0.35)
        t.cyl(px, py, 0.25 + H * 0.94, 0.25 + H * 0.94 + 0.03, min(0.3, bodyw * 0.1), mat("stripe"), 8)
    for p in small:
        sg = -1 if P(p) < mid else 1
        w = min(0.5, pwid(p) * 0.7)
        foot_out = P(p) + sg * plen(p) * 0.45
        edge = edge_side[sg]
        foot_in = min(max(edge, P(p) - plen(p) * 0.45), P(p) + plen(p) * 0.45) if False else edge
        pts = [xy(A(p), foot_out) + (0.1,), xy(A(p), edge) + (0.1,), xy(A(p), edge) + (0.25 + H * 0.45,)]
        t.path(pts, w / 2, mat("lead"), 4)
    return t


def f_axial(S_, m):
    a, b = S_.pads[0], S_.pads[1]
    d = math.hypot(b["x"] - a["x"], b["y"] - a["y"])
    ang = math.atan2(b["y"] - a["y"], b["x"] - a["x"])
    c, s = math.cos(ang), math.sin(ang)
    mx, my = (a["x"] + b["x"]) / 2, (a["y"] + b["y"]) / 2
    ux, uy = c, s
    bw, bh = S_.bw, S_.bh
    horiz_hull = abs(ux) > abs(uy)
    hd = (bh if horiz_hull else bw) if S_.body else min(2.5, d * 0.28)
    if S_.pre == "D":
        hl = max(3.2, min(0.5 * d, 5.2))
        hd = max(1.8, min(hl * 0.52, 2.8))
        if d > 12 or (S_.body and hd > 4):
            hl = (bw if horiz_hull else bh) * 0.9 if S_.body else hl
            hd = max(hd, 3.6)
    else:
        hl = min(6.3, 0.62 * d) if hd <= 4.2 else ((bw if horiz_hull else bh) if S_.body else d * 0.6)
        hd = max(1.6, min(hd, 2.6)) if hd <= 4.2 else hd
    t = Mesh()
    pre = S_.pre
    vertical = d < 4.2 and S_.body and abs(bw - bh) < 0.4 * max(bw, bh) and max(bw, bh) < 4.8 * 1.3
    if pre == "D":
        body, accent = "black", "stripe"
    elif d > 17 or hd > 4.5:
        body, accent = "white", "red"
    else:
        body, accent = ("resist", None)
    rb = max(0.5, min(hd, 9)) / 2
    if vertical:
        # standing: body over pad a (the pad nearest to the outline centre), lead b bent over the top
        bcx, bcy = S_.bc
        near, far = (a, b) if math.hypot(a["x"] - bcx, a["y"] - bcy) <= math.hypot(b["x"] - bcx, b["y"] - bcy) else (b, a)
        rb = max(0.8, min(max(bw, bh), 4.5) / 2 * 0.92)
        hb = max(3.0, min(rb * 3.0, 7.5))
        t.cyl(near["x"], near["y"], 0.3, 0.3 + hb, rb, mat(body), 16)
        if pre == "D":
            t.cyl(near["x"], near["y"], 0.3 + hb * 0.78, 0.3 + hb * 0.9, rb * 1.02, mat("stripe"), 16)
        else:
            for k, col in ((0.2, "epoxy"), (0.4, "black"), (0.6, "red")):
                t.cyl(near["x"], near["y"], 0.3 + hb * k, 0.3 + hb * (k + 0.08), rb * 1.02, mat("lead") if col == "lead" else mat("black" if col == "black" else "epoxy"), 16)
        top = 0.3 + hb + 0.4
        t.path([(far["x"], far["y"], -TH - 1.2), (far["x"], far["y"], top), (near["x"], near["y"], top), (near["x"], near["y"], 0.3 + hb)], 0.25, mat("lead"), 6)
        t.tube((near["x"], near["y"], -TH - 1.2), (near["x"], near["y"], 0.3), 0.25, mat("lead"), 6)
        return t
    hl = max(2.0, min(hl, d - 1.0 if d > 3 else d))
    body_z = 0.3 + rb
    p0 = (mx - ux * hl / 2, my - uy * hl / 2, body_z)
    p1 = (mx + ux * hl / 2, my + uy * hl / 2, body_z)
    # body with rounded ends (cylinder + slightly smaller end rings)
    t.tube(p0, p1, rb, mat(body), 14)
    if pre == "D":
        k = 0.78
        t.tube((mx + ux * hl * (k / 2 - 0.0), my + uy * hl * (k / 2), body_z), (mx + ux * hl * 0.43, my + uy * hl * 0.43, body_z), rb * 1.02, mat("stripe"), 14)
    elif body == "resist":
        for k, col in ((-0.28, "epoxy"), (-0.13, "black"), (0.02, "red"), (0.3, "tant")):
            q0 = (mx + ux * hl * k, my + uy * hl * k, body_z)
            q1 = (mx + ux * hl * (k + 0.07), my + uy * hl * (k + 0.07), body_z)
            t.tube(q0, q1, rb * 1.03, mat({"epoxy": "epoxy", "black": "black", "red": "red", "tant": "tant"}[col]), 14)
    for p, e in ((a, p0), (b, p1)):
        pad = (p["x"], p["y"])
        t.path([(pad[0], pad[1], -TH - 1.2), (pad[0], pad[1], body_z), e], 0.25, mat("lead"), 6)
    return t


def f_radial(S_, m):
    if S_.s.get("round"):
        cx, cy, r = S_.s["round"]
    elif S_.body:
        cx, cy = S_.bc
        r = min(S_.bw, S_.bh) / 2
    else:
        cx, cy, r = S_.cx, S_.cy, max(2.0, math.hypot(S_.maxx - S_.minx, S_.maxy - S_.miny) * 0.7)
    r = max(1.0, r * 0.97)
    h = S_.hh or max(5.0, min(r * 2 * 1.6, 25))
    t = Mesh()
    pre = S_.pre
    if S_.s.get("el"):
        # aluminium electrolytic: sleeve, top, polarity stripe, vent cross
        t.cyl(cx, cy, 0.3, 0.8, r * 0.98, mat("black"), 20, cap=False)
        t.cyl(cx, cy, 0.8, 0.3 + h * 0.96, r, mat("blue"), 24, cap=False)
        t.cyl(cx, cy, 0.3 + h * 0.96, 0.3 + h, r * 0.9, mat("silver"), 24)
        a, b = S_.pads
        sx, sy = (a["x"] - b["x"]), (a["y"] - b["y"])
        L = math.hypot(sx, sy) or 1
        ang0 = math.atan2(-sy, -sx)
        zt = 0.3 + h * 0.94
        for k in range(4):
            a1_, a2_ = ang0 - 0.42 + 0.21 * k, ang0 - 0.42 + 0.21 * (k + 1)
            rr = r * 1.008
            t.quad((cx + rr * math.cos(a1_), cy + rr * math.sin(a1_), 1.0), (cx + rr * math.cos(a2_), cy + rr * math.sin(a2_), 1.0),
                   (cx + rr * math.cos(a2_), cy + rr * math.sin(a2_), zt), (cx + rr * math.cos(a1_), cy + rr * math.sin(a1_), zt), mat("stripe"))
    else:
        t.cyl(cx, cy, 0.3, 0.3 + h, r, mat("film" if pre == "C" else "grey"), 20)
    through_leads(t, S_, 0.3)
    return t


def f_led(S_, m):
    if S_.s.get("round"):
        cx, cy, r = S_.s["round"]
    elif S_.body:
        cx, cy = S_.bc
        r = min(S_.bw, S_.bh) / 2
    else:
        cx, cy, r = S_.cx, S_.cy, 2.5
    r = max(0.9, r * 0.95)
    t = Mesh()
    t.cyl(cx, cy, 0.3, 1.2, r * 1.12, mat("ledbody"), 20)         # flange
    t.cyl(cx, cy, 1.2, 1.2 + r * 1.6, r, mat("ledbody"), 20, cap=False)
    t.dome(cx, cy, 1.2 + r * 1.6, r, r, mat("ledbody"), 20, 4)
    through_leads(t, S_, 0.3)
    return t


def f_to92(S_, m):
    pads = S_.pads
    if S_.body:
        x1, y1, x2, y2 = S_.body
    else:
        x1, y1, x2, y2 = S_.minx - 2.4, S_.miny - 2.4, S_.maxx + 2.4, S_.maxy + 2.4
    flat = S_.s.get("flat") or "x-"
    w, h = x2 - x1, y2 - y1
    # D profile: round side opposite the flat; circle diameter = across-flat dimension
    if flat[0] == "x":
        dia, dep = h, w
    else:
        dia, dep = w, h
    dia = min(dia, 5.2)
    R = dia / 2
    n = 20
    pts = []
    # build in local frame: flat at u = 0, body toward +u, circle centre at u = dep - R
    cu = dep - R
    for i in range(n + 1):
        a = -math.pi / 2 + math.pi * i / n
        pts.append((cu + R * math.cos(a), R * math.sin(a)))
    # back to flat; polygon (u, v)
    poly = [(0.0, R)] + [(u, v) for u, v in reversed(pts)] if False else None
    prof = [(0.0, -R)] + pts + [(0.0, R)]
    # clip circle part so that u >= 0
    prof = [(max(0.0, u), v) for u, v in prof]
    # orientation of local (u,v) -> package
    if flat == "x-":
        ox, oy, f = x1, (y1 + y2) / 2, lambda u, v: (ox + u, oy + v)
    elif flat == "x+":
        ox, oy, f = x2, (y1 + y2) / 2, lambda u, v: (ox - u, oy + v)
    elif flat == "y-":
        ox, oy, f = (x1 + x2) / 2, y1, lambda u, v: (ox + v, oy + u)
    else:
        ox, oy, f = (x1 + x2) / 2, y2, lambda u, v: (ox + v, oy - u)
    ring = [f(u, v) for u, v in prof]
    if flat in ("x+", "y-"):
        ring.reverse()
    t = Mesh()
    t.prism(ring, 0.3, 4.9, mat("black"), 0.9)
    # printed face on the flat
    through_leads(t, S_, 0.4, 0.22)
    return t


def f_power(S_, m):
    pads = S_.pads
    horiz = (S_.maxx - S_.minx) >= (S_.maxy - S_.miny)
    n = len(pads)
    if n == 1 or (S_.maxx - S_.minx < 0.1 and S_.maxy - S_.miny < 0.1):
        horiz = True
    A = (lambda x, y: x) if horiz else (lambda x, y: y)
    P = (lambda x, y: y) if horiz else (lambda x, y: x)

    def xy(a, p):
        return (a, p) if horiz else (p, a)
    prow = P(S_.cx, S_.cy)
    if S_.body:
        a0, a1 = (S_.body[0], S_.body[2]) if horiz else (S_.body[1], S_.body[3])
        p0, p1 = (S_.body[1], S_.body[3]) if horiz else (S_.body[0], S_.body[2])
    else:
        a0, a1 = min(A(p["x"], p["y"]) for p in pads) - 3, max(A(p["x"], p["y"]) for p in pads) + 3
        p0, p1 = prow - 2, prow + 2
    width = min(a1 - a0, 16)
    ac = (a0 + a1) / 2
    # which side of the pad row the outline extends to
    up = (p1 - prow) >= (prow - p0)
    near, far = (p0, p1) if up else (p1, p0)
    sgn = 1 if up else -1
    depth = abs(far - near)
    t = Mesh()
    metal = mat("silver")
    if depth <= 6.5:
        # standing package: plastic block + metal tab above
        thick = max(2.8, min(depth, 5.0))
        pc = (near + far) / 2
        up_ = (S_.s.get("pre") == "Q") and True
        hb = 9.2 if width < 11 else 12.0
        x1, y1 = xy(ac - width / 2, pc - thick / 2)
        x2, y2 = xy(ac + width / 2, pc + thick / 2)
        t.box(min(x1, x2), min(y1, y2), 0.5, max(x1, x2), max(y1, y2), 0.5 + hb, mat("black"))
        tw = width * 0.98
        x1, y1 = xy(ac - tw / 2, pc + sgn * thick * 0.3 - 0.25)
        x2, y2 = xy(ac + tw / 2, pc + sgn * thick * 0.3 + 0.25)
        t.box(min(x1, x2), min(y1, y2), 0.5 + hb, max(x1, x2), max(y1, y2), 0.5 + hb + (6.2 if width >= 9 else 0.1), metal)
        for p in pads:
            t.tube((p["x"], p["y"], -TH - 1.2), (p["x"], p["y"], 0.55), 0.3, mat("lead"), 6)
        return t
    # lying package: leads bent flat, plastic block, then the metal tab with a hole
    pl0 = near + sgn * 0.25 * depth
    pl1 = near + sgn * 0.72 * depth
    th = max(2.8, min(width * 0.45, 5.0))
    z0 = 0.8
    x1, y1 = xy(ac - width / 2, min(pl0, pl1))
    x2, y2 = xy(ac + width / 2, max(pl0, pl1))
    t.box(min(x1, x2), min(y1, y2), z0, max(x1, x2), max(y1, y2), z0 + th, mat("black"))
    x1, y1 = xy(ac - width / 2, min(pl1, far))
    x2, y2 = xy(ac + width / 2, max(pl1, far))
    t.box(min(x1, x2), min(y1, y2), z0 + th * 0.1, max(x1, x2), max(y1, y2), z0 + th * 0.1 + 1.3, metal)
    hole = (pl1 + far) / 2
    hx, hy = xy(ac, hole)
    t.cyl(hx, hy, z0 + th * 0.1 + 1.31, z0 + th * 0.1 + 1.33, min(1.7, width * 0.17), mat("dark"), 14)
    for p in pads:
        pa, pp = A(p["x"], p["y"]), P(p["x"], p["y"])
        zl = z0 + th * 0.35
        pts = [(*xy(pa, pp), -TH - 1.2), (*xy(pa, pp), zl)]
        pts += [(*xy(pa, pl0), zl)] if abs(pl0 - pp) > 0.2 else []
        t.path(pts + [(*xy(pa, pl0 + sgn * 0.1), zl)], 0.3, mat("lead"), 6)
    return t


def f_can(S_, m):
    if S_.s.get("round"):
        cx, cy, r = S_.s["round"]
    elif S_.body:
        cx, cy = S_.bc
        r = min(S_.bw, S_.bh) / 2
    else:
        cx, cy, r = S_.cx, S_.cy, 4.5
    r = max(1.5, r)
    h = 4.5 if r < 3.2 else (5.2 if r < 6.5 else 8.0)
    t = Mesh()
    t.cyl(cx, cy, 0.4, 0.4 + h, r * 0.82, mat("silver"), 24)
    t.cyl(cx, cy, 0.4, 0.4 + 0.7, r, mat("silver"), 24)
    # tab (index nib)
    t.box(cx + r * 0.7, cy - 0.35, 0.4, cx + r * 1.05, cy + 0.35, 1.0, mat("silver"))
    through_leads(t, S_, 0.5, 0.22)
    return t


def f_dip(S_, m):
    pads = S_.pads
    horiz = len(set(round(p["y"], 1) for p in pads)) == 2 and len(set(round(p["x"], 1) for p in pads)) > 2
    A = (lambda p: p["x"]) if horiz else (lambda p: p["y"])
    P = (lambda p: p["y"]) if horiz else (lambda p: p["x"])
    ps = sorted(set(round(P(p), 2) for p in pads))
    if len(ps) < 2:
        return f_box(S_, m)
    rowgap = ps[-1] - ps[0]
    pc = (ps[-1] + ps[0]) / 2
    along = sorted(set(round(A(p), 2) for p in pads))
    pitch = min([b - a for a, b in zip(along, along[1:]) if b - a > 0.2] or [2.54])
    a0, a1 = along[0], along[-1]
    ac = (a0 + a1) / 2
    length = (a1 - a0) + pitch * 0.82
    wid = min(rowgap * 0.82, 7.0) if rowgap < 9 else min(rowgap * 0.45, 8.6)
    wid = max(wid, 2.0)
    t = Mesh()
    z0, z1 = 0.4, 0.4 + 3.3
    def xy(a, p):
        return (a, p) if horiz else (p, a)
    x1, y1 = xy(ac - length / 2, pc - wid / 2)
    x2, y2 = xy(ac + length / 2, pc + wid / 2)
    t.prism([(min(x1, x2), min(y1, y2)), (max(x1, x2), min(y1, y2)), (max(x1, x2), max(y1, y2)), (min(x1, x2), max(y1, y2))], z0, z1, mat("black"), 0.96)
    # pin-1 end notch (a half disc dent on the pin 1 end) + dot
    p1 = S_.s["p1"]
    a1p = (p1[0] if horiz else p1[1])
    end = -1 if abs(a1p - a0) < abs(a1p - a1) else 1
    ex, ey = xy(ac + end * length / 2, pc)
    t.cyl(*xy(ac + end * (length / 2 - 0.9), pc), z1 + 0.01, z1 + 0.04, 0.35, mat("stripe"), 10) if False else None
    nx, ny = xy(ac + end * length / 2, pc)
    t.cyl(nx, ny, z0 + 1.2, z1 + 0.03, min(0.9, wid * 0.14), mat("dark"), 12)
    dx, dy = xy(ac + end * (length / 2 - 1.1), P(dict(x=p1[0], y=p1[1])) + (-1 if P(dict(x=p1[0], y=p1[1])) > pc else 1) * 0 + (pc - P(dict(x=p1[0], y=p1[1]))) * 0.55)
    t.cyl(dx, dy, z1 * 0.97, z1 + 0.04, min(0.45, wid * 0.08), mat("stripe"), 10)
    for p in pads:
        side = -1 if P(p) < pc else 1
        a, pp = A(p), P(p)
        pin = [(*xy(a, pp), -TH - 1.2), (*xy(a, pp), 1.0), (*xy(a, pc + side * wid / 2 * 1.02), 1.7)]
        t.path(pin, 0.23, mat("lead"), 6)
    return t


def f_header(S_, m):
    pads = S_.pads
    n = len(pads)
    xs = sorted(set(round(p["x"], 2) for p in pads))
    ys = sorted(set(round(p["y"], 2) for p in pads))
    pitch = 2.54
    cand = [b - a for a, b in zip(xs, xs[1:]) if b - a > 0.5] + [b - a for a, b in zip(ys, ys[1:]) if b - a > 0.5]
    if cand:
        pitch = min(cand)
    x1, y1, x2, y2 = S_.minx - pitch / 2, S_.miny - pitch / 2, S_.maxx + pitch / 2, S_.maxy + pitch / 2
    if S_.body and S_.bw < (x2 - x1) * 1.6 and S_.bh < (y2 - y1) * 1.6 and S_.bw > 1 and S_.bh > 1:
        x1, y1, x2, y2 = min(x1, S_.body[0]), min(y1, S_.body[1]), max(x2, S_.body[2]), max(y2, S_.body[3])
    t = Mesh()
    t.box(x1, y1, 0.0, x2, y2, 2.5, mat("black"))
    for p in pads:
        t.box(p["x"] - 0.32, p["y"] - 0.32, -TH - 1.2, p["x"] + 0.32, p["y"] + 0.32, 2.5 + 5.8, mat("gold"))
    return t


def f_terminal(S_, m):
    x1, y1, x2, y2 = S_.minx - 2.0, S_.miny - 3.0, S_.maxx + 2.0, S_.maxy + 3.0
    if S_.body:
        x1, y1, x2, y2 = min(x1, S_.body[0]), min(y1, S_.body[1]), max(x2, S_.body[2]), max(y2, S_.body[3])
    t = Mesh()
    hgt = 10.0
    t.box(x1, y1, 0.0, x2, y2, hgt, mat("green"))
    horiz = (S_.maxx - S_.minx) >= (S_.maxy - S_.miny)
    for p in S_.pads:
        t.cyl(p["x"], p["y"], hgt, hgt + 0.05, min(1.6, (min(x2 - x1, y2 - y1)) * 0.22), mat("dark"), 12)
        if horiz:
            t.box(p["x"] - 1.2, y1 - 0.02, 2.0, p["x"] + 1.2, y1 + 0.3, 6.0, mat("black"))
        else:
            t.box(x1 - 0.02, p["y"] - 1.2, 2.0, x1 + 0.3, p["y"] + 1.2, 6.0, mat("black"))
    through_leads(t, S_, 0.4, 0.3)
    return t


def f_box(S_, m):
    if S_.body:
        x1, y1, x2, y2 = S_.body
    else:
        x1, y1, x2, y2 = S_.minx - 1.5, S_.miny - 1.5, S_.maxx + 1.5, S_.maxy + 1.5
    # keep the body from overhanging absurdly: at least cover the pads
    w, h = x2 - x1, y2 - y1
    if w < 0.5 or h < 0.5:
        x1, y1, x2, y2 = S_.minx - 1, S_.miny - 1, S_.maxx + 1, S_.maxy + 1
        w, h = x2 - x1, y2 - y1
    hgt = max(2.0, min(min(w, h) * 0.6, 10.0))
    pre = S_.pre
    col = {"C": "film", "K": "blue", "X": "silver", "Q": "black", "U": "black", "L": "ind", "T": "dark", "S": "dark", "F": "red"}.get(pre, "grey")
    t = Mesh()
    z0 = 0.3 if any(not p["smd"] for p in S_.pads) else 0.05
    sm = all(p["smd"] for p in S_.pads)
    # chamfered top (looks less like a plain brick)
    t.prism([(x1, y1), (x2, y1), (x2, y2), (x1, y2)], z0, z0 + hgt, mat(col), 0.96)
    if sm:
        for p in S_.pads:
            t.box(p["x"] - p["w"] / 2 * 0.9, p["y"] - p["h"] / 2 * 0.9, 0.0, p["x"] + p["w"] / 2 * 0.9, p["y"] + p["h"] / 2 * 0.9, 0.2, mat("lead"))
    else:
        through_leads(t, S_, z0)
    return t


FAMILIES = dict(chip=f_chip, melf=f_melf, smdiode=f_smdiode, gull=f_gull, axial=f_axial, radial=f_radial, led=f_led,
                to92=f_to92, power=f_power, can=f_can, dip=f_dip, header=f_header, terminal=f_terminal, box=f_box)


def build(spec):
    S_ = S(spec)
    fam = FAMILIES.get(spec["f"], f_box)
    try:
        mesh = fam(S_, None)
    except Exception as e:  # never lose a model: fall back to a plain box
        print("FALLBACK", spec.get("key"), spec["f"], repr(e))
        mesh = f_box(S_, None)
    return mesh


def to_object(name, mesh):
    me = bpy.data.meshes.new(name)
    # weld identical vertices (primitives are built face by face) - keeps the pack small
    index, verts = {}, []
    remap = []
    for v in mesh.v:
        k = (round(v[0], 3), round(v[1], 3), round(v[2], 3))
        if k not in index:
            index[k] = len(verts)
            verts.append(k)
        remap.append(index[k])
    faces = []
    for f in mesh.f:
        q = [remap[i] for i in f]
        dedup = [q[i] for i in range(len(q)) if q[i] != q[i - 1]]
        faces.append(tuple(dedup) if len(set(dedup)) >= 3 else tuple(q))
    me.from_pydata(verts, [], faces)
    names = []
    for mt in mesh.m:
        if mt not in names:
            names.append(mt)
    for mt in names:
        me.materials.append(mt)
    idx = {id(mt): i for i, mt in enumerate(names)}
    for poly, mt in zip(me.polygons, mesh.m):
        poly.material_index = idx[id(mt)]
        poly.use_smooth = False
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def main():
    argv = sys.argv[sys.argv.index("--") + 1:]
    plan = json.load(open(argv[0]))
    out = argv[1]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    count = 0
    for spec in plan:
        mesh = build(spec)
        if not mesh.f:
            continue
        to_object(spec["key"], mesh)
        count += 1
    print("MODELS", count)
    bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_normals=False,
                              export_texcoords=False, export_apply=True, export_materials="EXPORT",
                              export_cameras=False, export_lights=False)


main()
