// Whole pipeline: text description + libraries -> .sch, .brd, BOM, previews.

import { parseDesign, resolveDesign } from "./design.js";
import { autoPlace, airwires } from "./placer.js";
import { layoutSchematic, writeSchematic } from "./schematic.js";
import { writeBoard } from "./board.js";
import { buildBom, bomCsv } from "./bom.js";
import { checkConsistency } from "./verify.js";

export function fileBaseName(title) {
  const s = String(title || "navrh")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return s.slice(0, 40) || "navrh";
}

/**
 * @returns {{ design, ok, errors, warnings, sch?, brd?, bom?, bomCsv?, layout?, placements?, airwires?, name }}
 */
export function generate(text, libraries) {
  const design = resolveDesign(parseDesign(text), libraries);
  const name = fileBaseName(design.title);
  const res = { design, name, errors: design.errors, warnings: design.warnings, ok: false };
  if (design.errors.length || !design.resolved.parts.length) {
    if (!design.errors.length) design.errors.push({ line: 0, msg: "popis neobsahuje žádnou součástku (part …)" });
    return res;
  }
  const { placements, warnings } = autoPlace(design.resolved, design.board, design.rules);
  for (const w of warnings) design.warnings.push({ line: 0, msg: w });
  const layout = layoutSchematic(design.resolved);
  res.layout = layout;
  res.placements = placements;
  res.airwires = airwires(design.resolved, placements);
  res.sch = writeSchematic(design, layout);
  res.brd = writeBoard(design, placements);
  for (const p of checkConsistency(res.sch, res.brd)) {
    design.errors.push({ line: 0, msg: `vnitřní kontrola schéma ↔ deska: ${p}` });
  }
  res.bom = buildBom(design.resolved);
  res.bomCsv = bomCsv(res.bom);
  res.ok = design.errors.length === 0;
  return res;
}
