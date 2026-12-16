// Pinch-zoom / drag-pan / wheel-zoom for the SVG views (works for touch, pen and mouse; no dependencies).
// The container keeps its size; its first <svg> child is transformed. Double-tap / double-click or the
// "⤢" button restores the fit-to-width view. A re-render (new <svg>) keeps the current zoom and position.

const MAX_ZOOM = 12;

export function attachPanZoom(box) {
  box.classList.add("pz");
  const t = { k: 1, x: 0, y: 0 };
  const pts = new Map(); // pointerId -> {x,y}
  let last = null; // previous gesture sample
  let moved = false;
  let lastTap = 0;

  const svg = () => box.querySelector("svg");
  const clamp = () => {
    const w = box.clientWidth;
    const h = box.clientHeight;
    t.k = Math.min(MAX_ZOOM, Math.max(1, t.k));
    t.x = Math.min(0, Math.max(w - w * t.k, t.x));
    const s = svg();
    const ch = s ? s.getBoundingClientRect().height / (curK || 1) : h;
    t.y = Math.min(0, Math.max(Math.min(0, h - ch * t.k), t.y));
  };
  let curK = 1;
  const apply = () => {
    const s = svg();
    if (!s) return;
    clamp();
    s.style.transformOrigin = "0 0";
    s.style.transform = t.k === 1 && !t.x && !t.y ? "" : `translate(${t.x}px, ${t.y}px) scale(${t.k})`;
    curK = t.k;
  };
  const reset = () => {
    t.k = 1;
    t.x = 0;
    t.y = 0;
    apply();
  };
  const zoomAt = (px, py, factor) => {
    const k = Math.min(MAX_ZOOM, Math.max(1, t.k * factor));
    const f = k / t.k;
    t.x = px - (px - t.x) * f;
    t.y = py - (py - t.y) * f;
    t.k = k;
    apply();
  };
  const local = (e) => {
    const r = box.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const sample = () => {
    const p = [...pts.values()];
    if (p.length === 1) return { x: p[0].x, y: p[0].y, d: 0 };
    return { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2, d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) };
  };

  box.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".pz-ctl")) return;
    box.setPointerCapture?.(e.pointerId);
    pts.set(e.pointerId, local(e));
    last = sample();
    moved = false;
  });
  box.addEventListener("pointermove", (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, local(e));
    const cur = sample();
    if (last && Math.hypot(cur.x - last.x, cur.y - last.y) + Math.abs(cur.d - last.d) > 0.5) moved = true;
    if (last) {
      if (pts.size >= 2 && last.d > 0) {
        const k0 = t.k;
        const k = Math.min(MAX_ZOOM, Math.max(1, k0 * (cur.d / last.d)));
        const f = k / k0;
        t.x = cur.x - (last.x - t.x) * f;
        t.y = cur.y - (last.y - t.y) * f;
        t.k = k;
      } else if (pts.size === 1) {
        t.x += cur.x - last.x;
        t.y += cur.y - last.y;
      }
      apply();
    }
    last = cur;
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size === 0 && !moved && e.type === "pointerup") {
      const now = Date.now();
      if (now - lastTap < 320) {
        if (t.k > 1.05) reset();
        else zoomAt(local(e).x, local(e).y, 2.5);
        lastTap = 0;
      } else lastTap = now;
    }
    last = pts.size ? sample() : null;
  };
  box.addEventListener("pointerup", up);
  box.addEventListener("pointercancel", up);
  box.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const p = local(e);
      zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015));
    },
    { passive: false }
  );

  // zoom buttons (handy with a mouse, and as a fallback on touch)
  const ctl = document.createElement("div");
  ctl.className = "pz-ctl";
  ctl.innerHTML = `<button type="button" data-z="in" aria-label="Přiblížit">+</button><button type="button" data-z="out" aria-label="Oddálit">−</button><button type="button" data-z="fit" aria-label="Celá deska">⤢</button>`;
  ctl.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const cx = box.clientWidth / 2;
    const cy = box.clientHeight / 2;
    if (b.dataset.z === "in") zoomAt(cx, cy, 1.6);
    else if (b.dataset.z === "out") zoomAt(cx, cy, 1 / 1.6);
    else reset();
  });
  box.appendChild(ctl);

  // keep the zoom when the SVG is re-rendered (colour change, regenerate)
  new MutationObserver(() => {
    apply();
  }).observe(box, { childList: true, subtree: true });
  return { reset };
}
