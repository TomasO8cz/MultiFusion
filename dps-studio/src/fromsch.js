// "I have my own schematic": read parts and nets from a schematic drawn in Fusion (.sch, or the
// .sch inside a .f3z) and turn them into the circuit description. The board, the PDFs and the
// .f3z are then made from it, while the schematic itself stays exactly as drawn.

import { parseXml, kid, kids, path } from "./xml.js";

const needsQuotes = (s) => s === "" || /[\s"'#]|\/\//.test(s);
const q = (s) => (needsQuotes(s) ? `"${String(s).replace(/"/g, "")}"` : s);

/** Does this EAGLE XML text hold a drawn schematic (parts placed on a sheet)? */
export function hasDrawnSchematic(text) {
  if (!/<schematic[\s>]/.test(text) || !/<instance\s/.test(text)) return false;
  try {
    const sch = path(parseXml(text), "drawing/schematic");
    return kids(kid(sch, "parts"), "part").length > 0;
  } catch {
    return false;
  }
}

/**
 * Schematic XML -> { text, parts, nets, warnings }. `fileName` is remembered in the description
 * ("schema <file>") so that the generator uses this very schematic as the .sch output.
 * opts: { board: "70x50", author: "" }
 */
export function schematicToDesign(schText, fileName, opts = {}) {
  const sch = path(parseXml(schText), "drawing/schematic");
  if (!sch) throw new Error(`${fileName}: neobsahuje schéma`);
  const warnings = [];
  const lines = [];
  const title = String(fileName).replace(/^.*[\\/]/, "").replace(/\.(sch|f3z)(\s*\(\d+\))?$/i, "").replace(/^ExtFile\..*$/, "") || "Moje schéma";
  lines.push(`# Zapojení převzaté z tvého schématu – schéma zůstane, jak jsi ho nakreslil.`);
  lines.push(`# Doplň rozměr desky, podpis a případně pevné pozice (at=x,y) a dej Vygenerovat.`);
  lines.push(`title ${title}`);
  lines.push(`schema ${q(fileName)}`);
  if (opts.author) lines.push(`author ${opts.author}`);
  lines.push(`board ${opts.board || "70x50"}`);
  lines.push(`rules school`);
  lines.push("");
  const parts = kids(kid(sch, "parts"), "part");
  for (const p of parts) {
    const a = p.attrs;
    if (a.name !== a.name.toUpperCase()) warnings.push(`${a.name}: ve Fusionu přejmenuj na velká písmena (${a.name.toUpperCase()}), jinak se deska se schématem nespáruje`);
    let line = `part ${q(a.name)} ${q(`${a.deviceset}:${a.device || ""}`)}`;
    if (a.value !== undefined) line += ` ${q(`value=${a.value}`)}`;
    line += ` ${q(`lib=${a.library}`)}`;
    if (a.technology) line += ` ${q(`tech=${a.technology}`)}`;
    lines.push(line);
  }
  lines.push("");
  let nets = 0;
  for (const sheet of kids(kid(sch, "sheets"), "sheet")) {
    for (const n of kids(kid(sheet, "nets"), "net")) {
      const refs = [];
      for (const seg of kids(n, "segment")) {
        for (const r of kids(seg, "pinref")) refs.push(`${q(`${r.attrs.part}.${r.attrs.gate}.${r.attrs.pin}`)}`);
      }
      if (!refs.length) continue;
      lines.push(`net ${q(n.attrs.name)}: ${[...new Set(refs)].join(" ")}`);
      nets++;
    }
  }
  return { text: lines.join("\n") + "\n", parts: parts.length, nets, warnings, title };
}
