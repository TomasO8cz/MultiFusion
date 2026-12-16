// User settings (colours of the board view, extra holes, routing effort, optional tabs).
// Pure data + (de)serialisation; the UI lives in app.js. Stored in localStorage by store.js.

export const DEFAULT_SETTINGS = {
  colors: {
    bottom: "#2f6fdb", // Bottom copper (blue is what the school prints)
    top: "#d8452f", // Top wire jumpers
    pads: "#b87333",
    silk: "#222222",
    dims: "#444444",
    board: "#fbfaf7",
  },
  allowJumpers: false, // false = only Bottom (blue); true = router may add straight Top wire jumpers
  showUnrouted: false, // unrouted connections are NOT drawn as dashed lines unless asked for
  attempts: 30, // routing attempts (10 – 10000): the router retries until every net is connected
  holes: [], // [{x, y, d}] extra holes in mm; the router keeps tracks away from them
  features: { board3d: false, bom: false, ai: false }, // tabs beyond Schéma / Osazovák / DPS
};

export const ATTEMPTS_MIN = 10;
export const ATTEMPTS_MAX = 10000;

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Merge a stored/partial object over the defaults and sanitise every field. */
export function normalizeSettings(raw) {
  const s = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  if (!raw || typeof raw !== "object") return s;
  for (const k of Object.keys(s.colors)) if (HEX.test(raw.colors?.[k] || "")) s.colors[k] = raw.colors[k];
  if (typeof raw.allowJumpers === "boolean") s.allowJumpers = raw.allowJumpers;
  if (typeof raw.showUnrouted === "boolean") s.showUnrouted = raw.showUnrouted;
  const a = Math.round(Number(raw.attempts));
  if (Number.isFinite(a)) s.attempts = Math.min(ATTEMPTS_MAX, Math.max(ATTEMPTS_MIN, a));
  if (Array.isArray(raw.holes)) {
    s.holes = raw.holes
      .map((h) => ({ x: Number(h.x), y: Number(h.y), d: Number(h.d) }))
      .filter((h) => Number.isFinite(h.x) && Number.isFinite(h.y) && Number.isFinite(h.d) && h.d > 0 && h.d < 50)
      .slice(0, 64);
  }
  for (const k of Object.keys(s.features)) if (typeof raw.features?.[k] === "boolean") s.features[k] = raw.features[k];
  return s;
}

/** "hole x,y d" lines for the description language (added to the text only when generating). */
export function holesDsl(holes) {
  return holes.map((h) => `hole ${num(h.x)},${num(h.y)} ${num(h.d)}`).join("\n");
}

/** Description text with the settings' holes appended (existing "hole" lines in the text are kept). */
export function withSettings(text, settings) {
  const extra = holesDsl(settings.holes);
  return extra ? `${text.replace(/\s+$/, "")}\n${extra}\n` : text;
}

const num = (v) => String(Math.round(v * 100) / 100);
