// Helvetica metrics (Adobe core font AFM, 1/1000 em) – used to size and align texts the way a
// proportional font prints them, and to reserve space for texts on the board.

const W = {
  " ": 278, "!": 278, '"': 355, "#": 556, $: 556, "%": 889, "&": 667, "'": 191, "(": 333, ")": 333, "*": 389, "+": 584,
  ",": 278, "-": 333, ".": 278, "/": 278, ":": 278, ";": 278, "<": 584, "=": 584, ">": 584, "?": 556, "@": 1015,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833, N: 722,
  O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611, "[": 278, "\\": 278,
  "]": 278, "^": 469, _: 556, "`": 333, a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222,
  j: 222, k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722,
  x: 500, y: 500, z: 500, "{": 334, "|": 260, "}": 334, "~": 584, "°": 400, "±": 584, "×": 584, "µ": 556,
};

/** em size (mm) of a proportional text whose EAGLE size (cap height) is `size` mm */
export const EM_PER_SIZE = 1.36;
export const CAP = 0.718; // Helvetica cap height / em

export function charWidth(ch) {
  if (W[ch] !== undefined) return W[ch];
  const base = ch.normalize("NFD")[0];
  if (W[base] !== undefined) return W[base];
  return 556;
}

/** Width in mm of `text` printed at EAGLE size `size`. */
export function textWidth(text, size) {
  let w = 0;
  for (const ch of String(text)) w += charWidth(ch);
  return (w / 1000) * size * EM_PER_SIZE;
}
