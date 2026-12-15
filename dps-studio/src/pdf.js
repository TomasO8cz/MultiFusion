// The three PDFs the school wants handed in, drawn from the generated .sch/.brd files:
//   Schéma.pdf       A4 landscape, fitted to the page, black
//   Plošný spoj.pdf  A4 portrait, 1:1, mirrored (for transfer onto the copper), black, solid:
//                    Bottom copper, pads, vias, holes, board outline, dimensions, author text
//   Osazovák.pdf     A4 portrait, fitted, component side: outline, part outlines, names, values,
//                    pads, wire jumpers
// The look follows the samples printed from Fusion/EAGLE (EAGLE caption: date, scale, mirrored).
//
// Minimal PDF 1.4 writer: one Helvetica font (standard 14, no embedding) with a custom encoding
// that covers Czech letters.

import { boardScene, schematicScene, layoutText, sceneBounds } from "./render.js";
import { EM_PER_SIZE } from "./font.js";

const PT = 72 / 25.4; // points per mm
const A4P = [210, 297]; // mm

// ----------------------------------------------------------------------------- font encoding
const EXTRA = [
  ["Č", "Ccaron"], ["č", "ccaron"], ["Ď", "Dcaron"], ["ď", "dcaron"], ["Ě", "Ecaron"], ["ě", "ecaron"],
  ["Ň", "Ncaron"], ["ň", "ncaron"], ["Ř", "Rcaron"], ["ř", "rcaron"], ["Š", "Scaron"], ["š", "scaron"],
  ["Ť", "Tcaron"], ["ť", "tcaron"], ["Ů", "Uring"], ["ů", "uring"], ["Ž", "Zcaron"], ["ž", "zcaron"],
  ["Á", "Aacute"], ["á", "aacute"], ["É", "Eacute"], ["é", "eacute"], ["Í", "Iacute"], ["í", "iacute"],
  ["Ó", "Oacute"], ["ó", "oacute"], ["Ú", "Uacute"], ["ú", "uacute"], ["Ý", "Yacute"], ["ý", "yacute"],
  ["Ä", "Adieresis"], ["ä", "adieresis"], ["Ö", "Odieresis"], ["ö", "odieresis"], ["Ü", "Udieresis"], ["ü", "udieresis"],
  ["ß", "germandbls"], ["°", "degree"], ["±", "plusminus"], ["×", "multiply"], ["µ", "mu"], ["Ω", "Omega"],
  ["–", "endash"], ["—", "emdash"], ["„", "quotedblbase"], ["“", "quotedblleft"], ["”", "quotedblright"], ["…", "ellipsis"],
  ["Ľ", "Lcaron"], ["ľ", "lcaron"], ["Ĺ", "Lacute"], ["ĺ", "lacute"], ["Ŕ", "Racute"], ["ŕ", "racute"], ["Ô", "Ocircumflex"], ["ô", "ocircumflex"],
];
const CODE = new Map(EXTRA.map(([ch], i) => [ch, 128 + i]));
const DIFFERENCES = `[128 ${EXTRA.map(([, g]) => "/" + g).join(" ")}]`;

function pdfString(s) {
  let out = "(";
  for (const ch of String(s)) {
    let c = ch.codePointAt(0);
    if (c >= 32 && c < 127) {
      out += ch === "(" || ch === ")" || ch === "\\" ? "\\" + ch : ch;
      continue;
    }
    c = CODE.get(ch);
    if (c === undefined) {
      const base = ch.normalize("NFD")[0];
      const b = base.codePointAt(0);
      out += b >= 32 && b < 127 ? base : "?";
      continue;
    }
    out += "\\" + c.toString(8).padStart(3, "0");
  }
  return out + ")";
}

// ----------------------------------------------------------------------------- page drawing
const n = (v) => (Math.abs(v) < 1e-9 ? "0" : (Math.round(v * 1000) / 1000).toString());

class Canvas {
  /** s: pt per mm, (ox, oy): page position (pt) of drawing origin, mirror: x -> -x */
  constructor(s, ox, oy, mirror) {
    this.s = s;
    this.ox = ox;
    this.oy = oy;
    this.mirror = mirror;
    this.ops = ["1 J 1 j"];
  }
  P(x, y) {
    return [this.ox + (this.mirror ? -x : x) * this.s, this.oy + y * this.s];
  }
  gray(g) {
    this.ops.push(`${n(g)} g ${n(g)} G`);
  }
  path(pts, close) {
    const [x0, y0] = this.P(...pts[0]);
    let o = `${n(x0)} ${n(y0)} m`;
    for (let i = 1; i < pts.length; i++) {
      const [x, y] = this.P(...pts[i]);
      o += ` ${n(x)} ${n(y)} l`;
    }
    return close ? o + " h" : o;
  }
  line(pts, w) {
    if (pts.length < 2) return;
    this.ops.push(`${n(Math.max(w, 0.08) * this.s)} w ${this.path(pts)} S`);
  }
  poly(pts, stroke = 0) {
    if (pts.length < 3) return;
    this.ops.push(stroke ? `${n(stroke * this.s)} w ${this.path(pts, true)} B` : `${this.path(pts, true)} f`);
  }
  circlePath(x, y, r) {
    const k = 0.5523 * r;
    const seg = [
      [[x + r, y + k], [x + k, y + r], [x, y + r]],
      [[x - k, y + r], [x - r, y + k], [x - r, y]],
      [[x - r, y - k], [x - k, y - r], [x, y - r]],
      [[x + k, y - r], [x + r, y - k], [x + r, y]],
    ];
    const [sx, sy] = this.P(x + r, y);
    let o = `${n(sx)} ${n(sy)} m`;
    for (const c of seg) o += " " + c.map((p) => this.P(...p).map(n).join(" ")).join(" ") + " c";
    return o + " h";
  }
  circle(x, y, r, w) {
    if (w > 0) this.ops.push(`${n(w * this.s)} w ${this.circlePath(x, y, r)} S`);
    else this.ops.push(`${this.circlePath(x, y, r)} f`);
  }
  disc(x, y, r, strokeW) {
    this.ops.push(strokeW ? `${n(strokeW * this.s)} w ${this.circlePath(x, y, r)} B` : `${this.circlePath(x, y, r)} f`);
  }
  /** text item from render.js; readable: keep glyphs readable even on a mirrored page (EAGLE does
   *  that for proportional texts, only vector-font texts such as dimensions print mirrored) */
  text(it, readable) {
    const L = layoutText(it, this.mirror);
    let { x, y, gx, gy, vx, vy } = L;
    if (readable && gx * vy - gy * vx < 0) {
      // same box, glyphs not mirrored: start from the other end of the baseline
      x += gx * L.w;
      y += gy * L.w;
      gx = -gx;
      gy = -gy;
      if (gx < -1e-6 || (Math.abs(gx) <= 1e-6 && gy < 0)) {
        // would read upside down: turn by 180° inside the same box
        x += gx * L.w + vx * L.h;
        y += gy * L.w + vy * L.h;
        gx = -gx;
        gy = -gy;
        vx = -vx;
        vy = -vy;
      }
    }
    // layoutText already mirrored the page coordinates: place without mirroring again
    const px = this.ox + x * this.s;
    const py = this.oy + y * this.s;
    const fs = it.size * EM_PER_SIZE * this.s;
    this.ops.push(`BT /F1 ${n(fs)} Tf ${n(gx)} ${n(gy)} ${n(vx)} ${n(vy)} ${n(px)} ${n(py)} Tm ${pdfString(it.s)} Tj ET`);
  }
  plainText(x, y, sizePt, s) {
    this.ops.push(`BT /F1 ${n(sizePt)} Tf ${n(x)} ${n(y)} Td ${pdfString(s)} Tj ET`);
  }
}

function buildPdf(pages) {
  const objs = [];
  const add = (s) => {
    objs.push(s);
    return objs.length;
  };
  const font = add(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences ${DIFFERENCES} >> >>`);
  const pagesId = objs.length + 1 + pages.length * 2;
  const kids = [];
  for (const p of pages) {
    const content = p.ops.join("\n");
    const c = add(`<< /Length ${new TextEncoder().encode(content).length} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${n(p.w)} ${n(p.h)}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  add(`<< /Type /Pages /Kids [${kids.map((k) => k + " 0 R").join(" ")}] /Count ${kids.length} >>`);
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  const enc = new TextEncoder();
  const chunks = [];
  let len = 0;
  const push = (s) => {
    const b = enc.encode(s);
    chunks.push(b);
    len += b.length;
  };
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(len);
    push(`${i + 1} 0 obj\n${o}\nendobj\n`);
  });
  const xref = len;
  push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}`);
  push(`trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

// ----------------------------------------------------------------------------- layout helpers
function caption(date) {
  const d = date || new Date();
  const p = (v) => String(v).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Place a drawing of `bounds` (mm) on a page. scale = 1 for 1:1, or "fit".
 * align: "center" | "topleft" (10 mm from the left and top edge, as the school print guide says)
 */
function pageCanvas(pageMm, bounds, { scale, mirror, align = "center", margin = 10 }) {
  const [pw, ph] = pageMm;
  let [x1, y1, x2, y2] = bounds;
  if (mirror) [x1, x2] = [-x2, -x1];
  const bw = x2 - x1;
  const bh = y2 - y1;
  const capRoom = 8; // mm kept for the caption
  const s = scale === "fit" ? Math.min((pw - 2 * margin) / bw, (ph - 2 * margin - capRoom) / bh) : scale;
  let left;
  let bottom;
  if (align === "topleft") {
    left = margin;
    bottom = ph - margin - bh * s;
  } else {
    left = (pw - bw * s) / 2;
    bottom = (ph - bh * s) / 2;
  }
  // canvas mm->pt: X = ox + x' * S where x' is the (mirrored) drawing coordinate
  const S = s * PT;
  const c = new Canvas(S, (left - x1 * s) * PT, (bottom - y1 * s) * PT, mirror);
  c.page = { w: pw * PT, h: ph * PT, f: s, bottomMm: bottom };
  return c;
}

function finishPage(c, text, showCaption) {
  if (showCaption) {
    c.gray(0);
    c.plainText(10 * PT, Math.max(4, c.page.bottomMm - 6) * PT, 8, text);
  }
  return { w: c.page.w, h: c.page.h, ops: c.ops };
}

// ----------------------------------------------------------------------------- the three prints
const COPPER = new Set([16, 17, 18, 20]);

export function copperPdf(brdText, { mirror = true, caption: cap = true, align = "center", label = "", date } = {}) {
  const scene = boardScene(brdText);
  const items = scene.filter((it) => COPPER.has(it.layer) || it.t === "hole" || it.layer === 23);
  const bounds = sceneBounds(items.filter((it) => it.layer !== 23));
  const c = pageCanvas(A4P, bounds, { scale: 1, mirror, align });
  c.gray(0);
  for (const it of items) {
    if (it.t === "line") c.line(it.pts, it.w);
    else if (it.t === "poly") c.poly(it.pts);
    else if (it.t === "circle" && it.layer !== 45) c.circle(it.x, it.y, it.r, it.w);
    else if (it.t === "pad") {
      if (it.pts) c.poly(it.pts);
      else c.disc(it.x, it.y, it.r);
    } else if (it.t === "text" && it.layer !== 23) c.text(it, !it.vector);
  }
  // drill holes white (pads, vias, mounting holes), as the "Solid" + "Black" print shows them
  c.gray(1);
  for (const it of items) {
    if (it.t === "pad" && it.hole > 0) c.disc(it.x, it.y, it.hole);
    else if (it.t === "hole") c.disc(it.x, it.y, it.r);
  }
  c.gray(0);
  const text = `${caption(date)}${mirror ? " mirrored" : ""} ${label}`.trim();
  return buildPdf([finishPage(c, text, cap)]);
}

const ASSEMBLY = new Set([20, 21, 25, 27, 51, 23, 1, 17, 18, 45]);

export function assemblyPdf(brdText, { caption: cap = true, align = "center", label = "", date } = {}) {
  const scene = boardScene(brdText);
  const items = scene.filter((it) => ASSEMBLY.has(it.layer) || it.t === "hole");
  const bounds = sceneBounds(items);
  const c = pageCanvas(A4P, bounds, { scale: "fit", mirror: false, align });
  c.gray(0);
  // jumpers first (thick grey line under the via outlines), then pads as outlines
  for (const it of items) {
    if (it.layer === 1 && it.t === "line") {
      c.gray(0.55);
      c.line(it.pts, 0.6);
      c.gray(0);
    }
  }
  for (const it of items) {
    if (it.layer === 1) continue;
    if (it.t === "line") c.line(it.pts, it.w);
    else if (it.t === "poly") c.poly(it.pts);
    else if (it.t === "circle" && it.layer !== 45) c.circle(it.x, it.y, it.r, it.w);
    else if (it.t === "text") c.text(it, false);
  }
  c.ops.push("1 g");
  for (const it of items) {
    if (it.t !== "pad") continue;
    if (it.pts) c.poly(it.pts, 0.12);
    else c.disc(it.x, it.y, it.r, 0.12);
  }
  c.gray(0);
  for (const it of items) if (it.t === "hole") c.circle(it.x, it.y, it.r, 0.12);
  const text = `${caption(date)} f=${c.page.f.toFixed(2)} ${label}`.trim();
  return buildPdf([finishPage(c, text, cap)]);
}

const SCHEMA = new Set([91, 94, 95, 96, 97, 98]);

export function schematicPdf(schText, { mirror = false, caption: cap = true, label = "", date } = {}) {
  const scene = schematicScene(schText).filter((it) => SCHEMA.has(it.layer));
  const bounds = sceneBounds(scene);
  const c = pageCanvas([A4P[1], A4P[0]], bounds, { scale: "fit", mirror, align: "center" });
  c.gray(0);
  for (const it of scene) {
    if (it.t === "line") c.line(it.pts, it.w);
    else if (it.t === "poly") c.poly(it.pts);
    else if (it.t === "circle") c.circle(it.x, it.y, it.r, it.w);
    else if (it.t === "text") c.text(it, true);
  }
  const text = `${caption(date)} f=${c.page.f.toFixed(2)}${mirror ? " mirrored" : ""} ${label}`.trim();
  return buildPdf([finishPage(c, text, cap)]);
}

export const PDF_NAMES = { schema: "Schéma.pdf", copper: "Plošný spoj.pdf", assembly: "Osazovák.pdf" };
