// DPS Studio – browser UI.

import { loadLibraryFile, buildCatalog, searchCatalog } from "./library.js";
import { parseDesign, nextPartName, SCHOOL_RULES } from "./design.js";
import { generateSteps } from "./generate.js";
import { routedBoardSvg, schematicFileSvg, boardSvg } from "./preview.js";
import { DEFAULT_SETTINGS, normalizeSettings } from "./settings.js";
import { mount3d } from "./board3d.js";
import { auditTransistors, auditSummary } from "./audit.js";
import { makeZip } from "./zip.js";
import { attachPanZoom } from "./panzoom.js";
import { buildPrompt, askClaude, extractDescription, MODEL } from "./ai.js";
import { listStoredLibs, putStoredLib, deleteStoredLib, getSetting, setSetting, putTemplate, getTemplate } from "./store.js";
import { EXAMPLE_TEXT } from "./examples.js";
import { fusionArchiveXml } from "./unzip.js";
import { copperPdf, assemblyPdf, schematicPdf, PDF_NAMES } from "./pdf.js";
import { buildF3z, inspectF3z } from "./f3z.js";
import { hasDrawnSchematic, schematicToDesign } from "./fromsch.js";
import { libraryIoBookmarklet } from "./libraryio.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const state = {
  files: new Map(), // fileName -> {text, kind, libraries, note}
  libraries: [],
  catalog: [],
  result: null,
  template: null, // {name, bytes}: the user's own .f3z, used as the shell of the .f3z output
  schematics: new Map(), // file name -> .sch text of schematics the user drew (kept as drawn)
  templates: new Map(), // file name -> .f3z bytes of dropped projects (this session)
  busy: false,
  settings: normalizeSettings(null),
  view3d: null,
};

// ----------------------------------------------------------------------------- libraries
function rebuildLibraries() {
  state.libraries = [...state.files.values()].flatMap((f) => f.libraries);
  state.catalog = buildCatalog(state.libraries).filter((e) => e.hasPackage || e.pins.some((p) => p.direction === "sup"));
  renderLibs();
  renderResults();
}

function addLibraryFile(fileName, text, persist = true) {
  const r = loadLibraryFile(fileName, text);
  state.files.set(fileName, { text, ...r });
  if (persist) putStoredLib(fileName, text);
  return r;
}

async function onFiles(fileList) {
  const msgs = [];
  for (const f of fileList) {
    try {
      let docs;
      if (/\.zip$/i.test(f.name)) {
        // a plain .zip of libraries (e.g. everything downloaded from library.io): one entry per file
        const all = await fusionArchiveXml(new Uint8Array(await f.arrayBuffer()));
        docs = all.filter((d) => /\.(sch|lbr)$/i.test(d.name));
        if (!docs.length) throw new Error("v archivu není žádná knihovna .lbr ani schéma .sch");
      } else if (/\.(f3z|fsch|fbrd|flbr|fprj)$/i.test(f.name)) {
        // Fusion archive: take the EAGLE XML inside (a .sch carries symbols + packages, so prefer it)
        const bytes = new Uint8Array(await f.arrayBuffer());
        if (/\.f3z$/i.test(f.name)) {
          try {
            const info = await inspectF3z(bytes);
            if (info.ok) {
              state.templates.set(f.name, bytes);
              state.template = { name: f.name, bytes };
              await putTemplate(f.name, bytes);
              renderTemplate();
              msgs.push({ cls: "ok", msg: `${f.name}: použije se i jako šablona pro výstup .f3z` });
            }
          } catch {
            // not an electronics project – libraries only
          }
        }
        const all = await fusionArchiveXml(bytes);
        const good = all.filter((d) => /\.(sch|lbr)$/i.test(d.name));
        docs = (good.length ? good : all).map((d, i, arr) => ({ name: arr.length > 1 ? `${f.name} (${i + 1})` : f.name, text: d.text }));
        if (!docs.length) throw new Error("v archivu Fusionu není schéma ani knihovna");
      } else {
        docs = [{ name: f.name, text: await f.text() }];
      }
      const many = docs.length > 5;
      let total = 0;
      for (const d of docs) {
        const r = addLibraryFile(d.name, d.text);
        if (many) {
          total += r.libraries.reduce((s, l) => s + l.devicesets.size, 0);
          continue;
        }
        if (hasDrawnSchematic(d.text)) msgs.push({ cls: "ok", msg: `${d.name}: obsahuje nakreslené schéma – klikni u něj na „použít schéma“ a aplikace z něj udělá desku a PDF` });
        const n = r.libraries.reduce((s, l) => s + l.devicesets.size, 0);
        msgs.push({ cls: "ok", msg: `${d.name}: ${r.libraries.length} knihoven, ${n} součástek` });
        if (r.note) msgs.push({ cls: "warn", msg: r.note });
      }
      if (many) msgs.push({ cls: "ok", msg: `${f.name}: ${docs.length} knihoven, ${total} součástek – uloženo v aplikaci (v tomto prohlížeči)` });
    } catch (e) {
      msgs.push({ cls: "err", msg: `${f.name}: ${e.message}` });
    }
  }
  rebuildLibraries();
  showMessages(msgs);
}

function renderTemplate() {
  const el = $("tpl-status");
  el.innerHTML = state.template
    ? `Šablona pro .f3z: <b>${esc(state.template.name)}</b> (tvůj projekt, zůstává jen v prohlížeči)`
    : "Pro výstup <b>.f3z</b> přetáhni sem jakýkoli svůj elektronický projekt <b>.f3z</b> z Fusionu (poslouží jako šablona). Bez něj stáhneš .sch + .brd.";
}

function useSchematic(fileName) {
  const f = state.files.get(fileName);
  if (!f) return;
  const cur = parseDesign($("editor").value);
  const board = cur.board.explicit ? `${cur.board.w}x${cur.board.h}` : "70x50";
  const r = schematicToDesign(f.text, fileName, { board, author: cur.author || $("set-author").value.trim() });
  state.schematics.set(fileName, f.text);
  // the .f3z the schematic came from is the right shell for the output
  const base = fileName.replace(/ \(\d+\)$/, "");
  if (state.templates.has(base)) state.template = { name: base, bytes: state.templates.get(base) };
  renderTemplate();
  $("editor").value = r.text;
  saveText();
  settingsFromText();
  showMessages([
    { cls: "ok", msg: `Převzato ze schématu: ${r.parts} součástek, ${r.nets} sítí. Zkontroluj rozměr desky a podpis nahoře a dej Vygenerovat.` },
    ...r.warnings.map((w) => ({ cls: "warn", msg: w })),
  ]);
}

function renderLibs() {
  const ul = $("lib-list");
  ul.innerHTML = "";
  // the school libraries are built in: locked, hidden, not removable – only a summary is shown
  const locked = [...state.files.values()].filter((f) => f.builtin);
  const nLocked = locked.reduce((a, f) => a + f.libraries.reduce((s2, l) => s2 + l.devicesets.size, 0), 0);
  $("lib-locked").innerHTML = ""; // the built-in libraries stay locked, no notice shown
  const own = [...state.files].filter(([, f]) => !f.builtin);
  if (!own.length) {
    ul.innerHTML = locked.length ? "" : `<li><small>Zatím žádná knihovna. Zkus <b>Ukázka</b> nahoře.</small></li>`;
    return;
  }
  for (const [fileName, f] of own) {
    const n = f.libraries.reduce((s, l) => s + l.devicesets.size, 0);
    const li = document.createElement("li");
    const names = f.kind === "lbr" ? "" : ` <small>(${f.libraries.length} knihoven)</small>`;
    li.innerHTML = `<span title="${esc(fileName)}">${esc(fileName)}${names}<br><small>${n} součástek${f.builtin ? ` · ${esc(f.builtin)}` : ""}</small></span>`;
    if (f.kind === "sch" && hasDrawnSchematic(f.text)) {
      const use = document.createElement("button");
      use.textContent = "použít schéma";
      use.className = "use-sch";
      use.title = "Vezme součástky a spoje z tohoto schématu; schéma zůstane, jak je, aplikace udělá desku, PDF a .f3z";
      use.onclick = () => useSchematic(fileName);
      li.appendChild(use);
    }
    const del = document.createElement("button");
    del.textContent = "✕";
    del.title = "Odebrat knihovnu";
    del.onclick = () => {
      state.files.delete(fileName);
      deleteStoredLib(fileName);
      rebuildLibraries();
    };
    li.appendChild(del);
    ul.appendChild(li);
  }
}

// ----------------------------------------------------------------------------- search
function renderResults() {
  const q = $("search").value;
  const ul = $("results");
  ul.innerHTML = "";
  if (!state.catalog.length) return;
  const hits = searchCatalog(state.catalog, q, 80);
  if (!hits.length) {
    ul.innerHTML = `<li class="hint">Nic nenalezeno.</li>`;
    return;
  }
  for (const e of hits) {
    const li = document.createElement("li");
    li.innerHTML = `<div><span class="name">${esc(e.ds.name)}</span><span class="lib">${esc(e.lib.name)}</span></div>`
      + (e.ds.description ? `<div class="desc" title="${esc(e.ds.description)}">${esc(e.ds.description)}</div>` : "");
    const pk = document.createElement("div");
    pk.className = "pk";
    for (const d of e.ds.devices) {
      const b = document.createElement("button");
      b.textContent = d.package || "(jen schéma)";
      b.title = `${e.ds.name}${d.name ? ":" + d.name : ""} – pouzdro ${d.package || "žádné"}\npiny: ${e.pins.map((p) => p.pin).slice(0, 30).join(" ")}`;
      b.onclick = () => insertPart(e, d);
      pk.appendChild(b);
    }
    li.appendChild(pk);
    ul.appendChild(li);
  }
}

function quoteTok(s) {
  return /[\s"#]/.test(s) || s === "" ? `"${s.replace(/"/g, "")}"` : s;
}

function insertPart(entry, device) {
  const ed = $("editor");
  const text = ed.value;
  const ds = entry.ds;
  let spec = ds.name;
  if (ds.devices.length > 1) spec += ":" + (device.name || device.package || "");
  const libs = new Set(state.catalog.filter((e) => e.ds.name === ds.name).map((e) => e.lib.name));
  const name = nextPartName(text, ds.prefix || "U");
  let line = `part ${name} ${quoteTok(spec)}`;
  if (ds.uservalue) line += " ?";
  if (libs.size > 1) line += ` lib=${quoteTok(entry.lib.name)}`;
  const lines = text.split("\n");
  let at = -1;
  lines.forEach((l, i) => {
    if (/^\s*part\b/i.test(l)) at = i;
  });
  if (at < 0) lines.forEach((l, i) => {
    if (/^\s*(title|board|rules)\b/i.test(l)) at = i;
  });
  lines.splice(at + 1, 0, line);
  ed.value = lines.join("\n");
  saveText();
  selectLine(at + 2, ds.uservalue ? "?" : null);
}

// ----------------------------------------------------------------------------- editor + settings
function saveText() {
  setSetting("text", $("editor").value);
}

function selectLine(lineNo, selectToken = null) {
  const ed = $("editor");
  const lines = ed.value.split("\n");
  if (lineNo < 1 || lineNo > lines.length) return;
  let start = 0;
  for (let i = 0; i < lineNo - 1; i++) start += lines[i].length + 1;
  let s = start;
  let e = start + lines[lineNo - 1].length;
  if (selectToken) {
    const k = lines[lineNo - 1].lastIndexOf(selectToken);
    if (k >= 0) {
      s = start + k;
      e = s + selectToken.length;
    }
  }
  ed.focus();
  ed.setSelectionRange(s, e);
  const lh = parseFloat(getComputedStyle(ed).lineHeight) || 19;
  ed.scrollTop = Math.max(0, (lineNo - 4) * lh);
}

function setDirective(text, kw, newLine) {
  const lines = text.split("\n");
  const re = new RegExp(`^\\s*${kw}\\b`, "i");
  const i = lines.findIndex((l) => re.test(l));
  if (i >= 0) lines[i] = newLine;
  else {
    let t = -1;
    lines.forEach((l, k) => {
      if (/^\s*(title|board)\b/i.test(l)) t = k;
    });
    lines.splice(t + 1, 0, newLine);
  }
  return lines.join("\n");
}

const DEFAULT_AUTHOR = "Tomáš Řezanina";

function settingsFromText() {
  const d = parseDesign($("editor").value);
  $("set-w").value = d.board.w;
  $("set-h").value = d.board.h;
  $("set-width").value = round(d.rules.widthMil);
  $("set-clear").value = round(d.rules.clearanceMil);
  $("set-gap").value = round(d.rules.gapMm);
  $("set-single").checked = d.rules.singleSided;
  $("set-author").value = d.author || DEFAULT_AUTHOR;
}

function settingsToText() {
  let t = $("editor").value;
  const w = parseFloat($("set-w").value) || 70;
  const h = parseFloat($("set-h").value) || 50;
  t = setDirective(t, "board", `board ${w}x${h}`);
  const r = [`width=${parseFloat($("set-width").value) || SCHOOL_RULES.widthMil}mil`,
    `clearance=${parseFloat($("set-clear").value) || SCHOOL_RULES.clearanceMil}mil`];
  const gap = parseFloat($("set-gap").value);
  if (Number.isFinite(gap) && gap !== SCHOOL_RULES.gapMm) r.push(`gap=${gap}mm`);
  if (!$("set-single").checked) r.push("sides=2");
  t = setDirective(t, "rules", `rules ${r.join(" ")}`);
  const author = $("set-author").value.trim();
  if (author) t = setDirective(t, "author", `author ${author}`);
  else t = t.split("\n").filter((l) => !/^\s*author\b/i.test(l)).join("\n");
  $("editor").value = t;
  saveText();
}

function round(v) {
  return Math.round(v * 100) / 100;
}

// ----------------------------------------------------------------------------- generate
function showMessages(list) {
  const ul = $("messages");
  ul.innerHTML = "";
  for (const m of list) {
    const li = document.createElement("li");
    li.className = m.cls;
    li.innerHTML = (m.line ? `<span class="ln">ř. ${m.line}</span>` : "") + esc(m.msg);
    if (m.line) li.onclick = () => selectLine(m.line);
    ul.appendChild(li);
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function generateNow() {
  if ($("editor").value.trim() && !parseDesign($("editor").value).author && $("set-author").value.trim()) settingsToText(); // default podpis
  saveText();
  if (state.busy) return;
  if (!state.libraries.length) {
    showMessages([{ cls: "err", msg: "Nejdřív nahraj knihovnu (.f3z nebo .lbr z Fusionu) – nebo klikni na Ukázka." }]);
    return;
  }
  state.busy = true;
  $("btn-generate").disabled = true;
  const t0 = Date.now();
  let res;
  try {
    // a schematic named in the description but not used this session: take it from the libraries
    const text = $("editor").value;
    const want = parseDesign(text).schematic;
    if (want && !state.schematics.has(want) && state.files.has(want)) state.schematics.set(want, state.files.get(want).text);
    const it = generateSteps(text, state.libraries, { schematics: state.schematics, attempts: state.settings.attempts, bottomOnly: !state.settings.allowJumpers, holes: state.settings.holes });
    for (;;) {
      const step = it.next();
      if (step.done) {
        res = step.value;
        break;
      }
      showMessages([{ cls: "busy", msg: step.value }]);
      await tick();
      await tick();
    }
  } catch (e) {
    console.error(e);
    showMessages([{ cls: "err", msg: `Chyba generátoru: ${e.message}` }]);
    return;
  } finally {
    state.busy = false;
    $("btn-generate").disabled = false;
  }
  state.result = res.ok ? res : null;
  const msgs = [
    ...res.errors.map((e) => ({ cls: "err", line: e.line, msg: e.msg })),
    ...res.warnings.map((w) => ({ cls: "warn", line: w.line, msg: w.msg })),
  ];
  if (res.ok) {
    const r = res.design.resolved;
    const rt = res.routing;
    const routed = rt && !rt.unrouted ? "všechny spoje propojené" : rt ? `${rt.unrouted} spojů zbývá dotáhnout` : "";
    msgs.unshift({ cls: "ok", msg: `Hotovo za ${((Date.now() - t0) / 1000).toFixed(1)} s: ${r.parts.length} součástek, ${r.nets.length} sítí, ${routed}. Soubory ke stažení jsou nad náhledem.` });
  }
  if (res.ok && res.routing?.unrouted && !state.settings.allowJumpers) {
    msgs.push({ cls: "warn", msg: `Jen v Bottom zůstalo ${res.routing.unrouted} spojů nepropojených. Zkus víc pokusů nebo v Nastavení povol drátové propojky v Top.` });
  }
  showMessages(msgs);
  for (const id of ["dl-zip", "dl-sch", "dl-brd", "dl-bom", "dl-f3z", "dl-pdf-sch", "dl-pdf-cu", "dl-pdf-as"]) $(id).disabled = !res.ok;
  if (!res.ok) return;
  settingsFromText();
  $("board-view").className = "view";
  renderViews();
  $("sch-view").className = "view";
  $("sch-view").innerHTML = schematicFileSvg(res.sch);
  $("asm-view").className = "view";
  $("asm-view").innerHTML = boardSvg(res, { airwires: false });
  renderBom(res.bom);
  const rt = res.routing;
  $("stats").textContent = `${res.design.board.w} × ${res.design.board.h} mm` + (rt ? ` · spoje ${Math.round(rt.length)} mm · propojky ${rt.jumpers.length}` : "");
}

/** Board view + 3D view with the colours from the settings (re-drawn when they change). */
function renderViews() {
  const res = state.result;
  if (!res) return;
  const c = state.settings.colors;
  $("board-view").className = "view";
  $("board-view").innerHTML = routedBoardSvg(res.brd, res.missing, { colors: c, showUnrouted: state.settings.showUnrouted });
  if (state.view3d) {
    state.view3d.destroy();
    state.view3d = null;
  }
  if (state.settings.features.board3d) {
    try {
      state.view3d = mount3d($("b3d-canvas"), res, c);
    } catch (e) {
      console.warn("3D", e);
    }
  }
}

function renderBom(rows) {
  const v = $("bom-view");
  v.className = "view";
  v.innerHTML = `<table class="bom"><thead><tr><th>#</th><th>Označení</th><th>Ks</th><th>Hodnota</th><th>Součástka</th><th>Pouzdro</th><th>Knihovna</th></tr></thead><tbody>${rows
    .map((r) => `<tr><td>${r.item}</td><td>${esc(r.refs.join(", "))}</td><td>${r.qty}</td><td>${esc(r.value)}</td><td>${esc(r.deviceset)}</td><td>${esc(r.package)}</td><td>${esc(r.library)}</td></tr>`)
    .join("")}</tbody></table>`;
}

function download(name, data, mime) {
  const blob = data instanceof Uint8Array ? new Blob([data], { type: mime }) : new Blob([data], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

const FUSION_STEPS = `Postup ve Fusion
================
A) Projekt .f3z (doporučeno)
1. Ve Fusionu otevři Data Panel > Upload (nebo File > Open > Open from my computer)
   a vyber soubor .f3z. Vznikne elektronický návrh se schématem i deskou.
2. Otevři desku. Součástky jsou rozmístěné a propojené ve vrstvě Bottom,
   drátové propojky jsou rovné spoje ve vrstvě Top. Co aplikace nepropojila,
   zůstalo jako vzdušné čáry (airwires) – dotáhni je ručně.
3. Spusť DRC (pravidla 40 mil jsou v desce). 3D model desky aktualizuj
   tlačítkem Push to 3D PCB.

B) Když .f3z nejde otevřít: File > Upload, vyber .sch i .brd NAJEDNOU
   a nech zaškrtnuté "Create Electronics Design".

PDF k odevzdání (Schéma, Plošný spoj, Osazovák) jsou už v balíčku.
Pokud upravíš desku ve Fusionu, vytiskni je znovu: Print > PDF,
plošný spoj jen vrstvy 16, 17, 18, 20, měřítko 1, Mirror, Black, Solid.
`;

function prettyName(r) {
  const t = String(r.design.title || r.name).replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim();
  return t || r.name;
}

function printOpts() {
  return {
    mirror: $("pr-mirror").checked,
    caption: $("pr-caption").checked,
    align: $("pr-align").value,
  };
}

function pdfs(r) {
  const o = printOpts();
  const base = prettyName(r);
  return {
    schema: schematicPdf(r.sch, { caption: o.caption, label: `${base}.sch` }),
    copper: copperPdf(r.brd, { mirror: o.mirror, caption: o.caption, align: o.align, label: `${base}.brd` }),
    assembly: assemblyPdf(r.brd, { caption: o.caption, align: o.align, label: `${base}.brd` }),
  };
}

async function makeF3z(r) {
  if (!state.template) return null;
  // own schematic: keep the template's .fsch untouched when the schematic came from that project
  const keepSch = r.ownSchematic && r.design.schematic.replace(/ \(\d+\)$/, "") === state.template.name;
  return buildF3z(state.template.bytes, { sch: keepSch ? null : r.sch, brd: r.brd, title: prettyName(r) });
}

async function downloadF3z() {
  const r = state.result;
  if (!r) return;
  if (!state.template) {
    showMessages([{ cls: "warn", msg: "Pro .f3z potřebuju šablonu: přetáhni do pole Knihovny jakýkoli svůj elektronický projekt .f3z z Fusionu (třeba minulou úlohu). Zatím stahuji .sch + .brd." }]);
    downloadAll();
    return;
  }
  try {
    download(`${prettyName(r)}.f3z`, await makeF3z(r), "application/octet-stream");
  } catch (e) {
    showMessages([{ cls: "err", msg: `.f3z se nepodařilo složit: ${e.message}` }]);
  }
}

function downloadPdf(kind) {
  const r = state.result;
  if (!r) return;
  download(PDF_NAMES[kind], pdfs(r)[kind], "application/pdf");
}

async function downloadAll() {
  const r = state.result;
  if (!r) return;
  const base = prettyName(r);
  const p = pdfs(r);
  const files = [];
  try {
    const f3z = await makeF3z(r);
    if (f3z) files.push({ name: `${base}.f3z`, data: f3z });
  } catch (e) {
    showMessages([{ cls: "err", msg: `.f3z se nepodařilo složit: ${e.message}` }]);
  }
  files.push(
    { name: PDF_NAMES.schema, data: p.schema },
    { name: PDF_NAMES.copper, data: p.copper },
    { name: PDF_NAMES.assembly, data: p.assembly },
    { name: `${r.name}.sch`, data: r.sch },
    { name: `${r.name}.brd`, data: r.brd },
    { name: `${r.name}_rozpiska.csv`, data: r.bomCsv },
    { name: `${r.name}_zapojeni.txt`, data: $("editor").value },
    { name: "postup_ve_fusion.txt", data: FUSION_STEPS },
  );
  download(`${base}.zip`, makeZip(files), "application/zip");
}

// ----------------------------------------------------------------------------- AI
async function copyPrompt() {
  if (!state.libraries.length) {
    showMessages([{ cls: "err", msg: "Prompt potřebuje katalog – nejdřív nahraj své knihovny." }]);
    return;
  }
  const p = buildPrompt(state.libraries, { notes: $("ai-notes").value.trim() });
  try {
    await navigator.clipboard.writeText(p);
    $("ai-status").textContent = `Prompt zkopírován (${Math.round(p.length / 1000)} tis. znaků). Vlož ho do Claude a přilož PDF.`;
  } catch {
    download("prompt_pro_claude.txt", p, "text/plain;charset=utf-8");
    $("ai-status").textContent = "Schránka není dostupná – prompt se stáhl jako soubor.";
  }
}

async function runAi() {
  const key = $("ai-key").value.trim();
  if (!key) {
    $("ai-status").textContent = "Zadej API klíč (nebo použij variantu A bez klíče).";
    return;
  }
  if (!state.libraries.length) {
    $("ai-status").textContent = "Nejdřív nahraj své knihovny – Claude smí použít jen ty součástky.";
    return;
  }
  setSetting("apikey", $("ai-remember").checked ? key : null);
  const f = $("ai-file").files[0];
  const file = f ? { name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) } : null;
  const prompt = buildPrompt(state.libraries, { notes: $("ai-notes").value.trim() });
  $("btn-ai").disabled = true;
  $("ai-status").textContent = "Claude čte zadání a navrhuje zapojení… (obvykle 1–3 minuty)";
  try {
    const reply = await askClaude({ apiKey: key, prompt, file });
    $("editor").value = extractDescription(reply);
    saveText();
    $("ai-status").textContent = "Hotovo – zapojení je v editoru. Zkontroluj ho a dej Vygenerovat.";
    generateNow();
  } catch (e) {
    $("ai-status").textContent = e.message;
  } finally {
    $("btn-ai").disabled = false;
  }
}

// ----------------------------------------------------------------------------- help
const HELP = `
<h3>1. Knihovny z Fusionu</h3>
<p>Aplikace kreslí jen součástkami, které máš ve Fusionu – stejná pouzdra, značky i 3D modely.</p>
<p><b>Školní knihovny jsou vestavěné:</b> všech 55 knihoven z library.io (PaJa, GM, gme, Rezistory… přes 4 400 součástek) je v aplikaci hned po otevření. Hledej vlevo; v zapojení piš knihovnu přes <code>lib=</code>, např. <code>lib=#PaJa_10</code> nebo <code>lib="! Rezistory"</code>. Vlastní knihovny můžeš přidat:</p>
<ul>
<li><b>Máš schéma nakreslené ve Fusionu?</b> Přetáhni sem jeho <code>.f3z</code> a u souboru klikni na <b>použít schéma</b>. Aplikace vezme součástky a spoje, tvoje schéma nechá beze změny a udělá desku, PDF a <code>.f3z</code>.</li>
<li><b>Nejrychleji:</b> přetáhni sem svůj projekt <code>.f3z</code> (ve Fusionu v Data Panelu pravým na návrh &gt; <b>Download</b> &gt; <code>.f3z</code>). Načtou se všechny knihovny, které v něm jsou, a projekt poslouží i jako šablona pro výstup <code>.f3z</code>.</li>
<li>Nebo knihovnu: otevři ji ve Fusionu, <b>File &gt; Export</b> &gt; formát <b>EAGLE</b> (<code>.lbr</code>), a přetáhni sem.</li>
<li><b>Všechny knihovny z library.io najednou:</b> přetáhni tento odkaz na lištu záložek: <a id="lio-bookmarklet" class="bookmarklet" href="#">⬇ library.io → DPS Studio</a>. Pak se na <a href="https://library.io" target="_blank" rel="noopener">library.io</a> přihlas, otevři Dashboard (seznam tvých knihoven) a klikni na záložku. Stáhne se <code>library_io_knihovny.zip</code> se všemi knihovnami jako <code>.lbr</code>; ten přetáhni sem a aplikace si je uloží.</li>
</ul>
<p>Knihovny i šablona zůstávají jen v tomto prohlížeči.</p>
<h3>2. Zapojení</h3>
<p>Napiš ho ručně, poskládej z hledání vlevo, nebo ho nech napsat Clauda ze zadání (karta <b>AI návrh</b>).</p>
<pre>title Blikač s NE555
author Jan Novák                  # podpis na desku (jméno)
board 70x50                      # rozměr desky v mm
rules width=40mil clearance=40mil
part X1  ARK500/2  9V edge       # edge = na okraj desky
part R1  R:_10  1k               # součástka:pouzdro hodnota
part IO1 NE555:DIL8
part LED1 LED_5 RED at=10.16,45.72   # pevná poloha (mm), dostane kótu
net VCC: X1.1 R1.1 IO1.VCC IO1.RES
net GND: X1.2 IO1.GND</pre>
<p>Pin piš jménem (<code>IO1.VCC</code>) nebo číslem plošky (<code>IO1.8</code>). U součástky s více hradly <code>IC1.A.OUT</code>.</p>
<h3>Příklad krok za krokem</h3>
<ol>
<li>Klikni nahoře na <b>Ukázka</b>. Do pole Zapojení se vloží semafor (tři LED, dvě zenerky, tranzistory BC547 a BC640) a rovnou se vygeneruje.</li>
<li>Záložka <b>Schéma</b> ukáže schéma, <b>Osazovák</b> rozmístění součástek a <b>DPS</b> desku: spoje ve vrstvě Bottom jsou modře, případné propojky červeně.</li>
<li>Pod tlačítkem Vygenerovat je počet nepropojených spojů. Když nějaké zůstanou, zvyš v Nastavení počet pokusů nebo povol propojky v Top.</li>
<li>V <b>Nastavení</b> změníš barvy čar, přidáš otvory (např. 4 rohy) a zapneš 3D desku, rozpisku nebo AI návrh.</li>
<li>Vpravo nahoře si stáhneš <b>Projekt .f3z</b> nebo jednotlivá PDF.</li>
</ol>
<h3>3. Co dostaneš</h3>
<ul>
<li><b>Projekt .f3z</b> – schéma i deska v jednom, otevřeš ve Fusionu (Data Panel &gt; Upload). Deska je rozmístěná a propojená ve vrstvě Bottom, propojky rovně ve vrstvě Top, kóty a podpis ve vrstvě 20. Co se nepodařilo propojit, zůstane jako vzdušná čára (žlutě v náhledu) – dotáhni ručně.</li>
<li><b>Schéma.pdf, Plošný spoj.pdf, Osazovák.pdf</b> – tři PDF k odevzdání (plošný spoj 1:1, zrcadlově, černě).</li>
<li>Pro jistotu i <code>.sch</code> + <code>.brd</code> (Fusion: File &gt; Upload, oba najednou, „Create Electronics Design“) a rozpiska <code>.csv</code>.</li>
</ul>
<p>Výchozí pravidla: spoje a mezery 40 mil, jen vrstva Bottom, propojky (když je povolíš) rovné ve vrstvě Top a nikdy do díry jiné součástky.</p>`;

// ----------------------------------------------------------------------------- init
const isPhone = () => window.matchMedia("(max-width: 760px)").matches;

/** Phone layout: one pane at a time (left = libraries, mid = circuit, right = result tabs), switched from the bottom bar. */
function setPane(pane) {
  document.querySelector(".layout").dataset.pane = pane;
  syncNav();
}

function syncNav() {
  const pane = document.querySelector(".layout").dataset.pane;
  const tab = document.querySelector(".tabs button.active")?.dataset.tab;
  for (const b of document.querySelectorAll("#bottom-nav button")) {
    const on = b.dataset.pane ? b.dataset.pane === pane : pane === "right" && b.dataset.tab === tab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-current", on ? "page" : "false");
  }
}

function initTabs() {
  for (const b of document.querySelectorAll(".tabs button")) {
    b.onclick = () => {
      for (const x of document.querySelectorAll(".tabs button")) x.classList.toggle("active", x === b);
      for (const body of document.querySelectorAll(".tab-body")) body.hidden = body.dataset.body !== b.dataset.tab;
      if (isPhone()) document.querySelector(".layout").dataset.pane = "right";
      syncNav();
    };
  }
  for (const b of document.querySelectorAll("#bottom-nav button")) {
    b.onclick = () => (b.dataset.pane ? setPane(b.dataset.pane) : showTab(b.dataset.tab));
  }
  for (const id of ["sch", "asm", "board"]) attachPanZoom(document.querySelector(`.tab-body[data-body="${id}"]`));
  document.querySelector(".layout").dataset.pane = "mid";
  syncNav();
}

// ----------------------------------------------------------------------------- settings
function saveSettings() {
  setSetting("settings", JSON.stringify(state.settings));
}

function applyFeatures() {
  const f = state.settings.features;
  for (const b of document.querySelectorAll(".tabs button[data-feature]")) b.hidden = !f[b.dataset.feature];
  const act = document.querySelector(".tabs button.active");
  if (act && act.hidden) showTab("sch");
}

function renderHoles() {
  const tb = $("holes-body");
  tb.innerHTML = "";
  state.settings.holes.forEach((h, i) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${h.x}</td><td>${h.y}</td><td>${h.d}</td><td></td>`;
    const del = document.createElement("button");
    del.type = "button";
    del.textContent = "✕";
    del.onclick = () => {
      state.settings.holes.splice(i, 1);
      saveSettings();
      renderHoles();
    };
    tr.lastChild.appendChild(del);
    tb.appendChild(tr);
  });
}

function initSettingsUi() {
  try {
    state.settings = normalizeSettings(JSON.parse(getSetting("settings", "null")));
  } catch {
    state.settings = normalizeSettings(null);
  }
  const S = state.settings;
  const colorIds = { bottom: "col-bottom", top: "col-top", pads: "col-pads", silk: "col-silk", dims: "col-dims", board: "col-board" };
  const sync = () => {
    for (const [k, id] of Object.entries(colorIds)) $(id).value = S.colors[k];
    $("set-unrouted").checked = S.showUnrouted;
    $("set-jumpers").checked = S.allowJumpers;
    $("set-attempts").value = S.attempts;
    for (const k of Object.keys(S.features)) $("feat-" + k).checked = S.features[k];
    renderHoles();
    applyFeatures();
  };
  sync();
  for (const [k, id] of Object.entries(colorIds)) {
    $(id).oninput = () => {
      S.colors[k] = $(id).value;
      saveSettings();
      renderViews();
    };
  }
  $("col-reset").onclick = () => {
    S.colors = { ...DEFAULT_SETTINGS.colors };
    saveSettings();
    sync();
    renderViews();
  };
  $("set-unrouted").onchange = () => {
    S.showUnrouted = $("set-unrouted").checked;
    saveSettings();
    renderViews();
  };
  $("set-jumpers").onchange = () => {
    S.allowJumpers = $("set-jumpers").checked;
    saveSettings();
  };
  $("set-attempts").onchange = () => {
    S.attempts = normalizeSettings({ attempts: $("set-attempts").value }).attempts;
    $("set-attempts").value = S.attempts;
    saveSettings();
  };
  for (const k of Object.keys(S.features)) {
    $("feat-" + k).onchange = () => {
      S.features[k] = $("feat-" + k).checked;
      saveSettings();
      applyFeatures();
      renderViews();
    };
  }
  $("hole-add").onclick = () => {
    const h = { x: parseFloat($("hole-x").value), y: parseFloat($("hole-y").value), d: parseFloat($("hole-d").value) };
    if (![h.x, h.y, h.d].every(Number.isFinite) || h.d <= 0) return;
    S.holes.push(h);
    saveSettings();
    renderHoles();
  };
  $("hole-corners").onclick = () => {
    const d = parseDesign($("editor").value);
    const m = 4;
    for (const [x, y] of [[m, m], [d.board.w - m, m], [d.board.w - m, d.board.h - m], [m, d.board.h - m]]) S.holes.push({ x, y, d: 3.2 });
    saveSettings();
    renderHoles();
  };
  $("btn-settings").onclick = () => $("dlg-settings").showModal();
  $("btn-audit").onclick = () => {
    const rows = auditTransistors(state.libraries);
    const sum = auditSummary(rows);
    const out = $("audit-out");
    out.hidden = false;
    out.textContent =
      `Zkontrolováno ${sum.total} tranzistorových zařízení, k ověření: ${sum.bad}.\n` +
      sum.badRows.slice(0, 60).map((r) => `[${r.lib}] ${r.deviceset}${r.device ? "/" + r.device : ""} (${r.package}): ${r.problems.filter((p) => !p.startsWith("chybí 3D")).join("; ")}`).join("\n");
  };
}

function showTab(name) {
  document.querySelector(`.tabs button[data-tab="${name}"]`).click();
}

function loadExample() {
  $("editor").value = EXAMPLE_TEXT;
  settingsFromText();
  showTab("board");
  generateNow();
}

/** Libraries built into the app: the school libraries from library.io (tools/build.mjs embeds examples/library_io_knihovny.zip). */
async function loadBundledLibs() {
  let pack = typeof window !== "undefined" ? window.DPS_BUNDLED_LIBS : null;
  try {
    let bytes;
    if (pack && pack.zip) {
      const bin = atob(pack.zip);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      // development (index.html from a server): the zip next to the sources
      const r = await fetch("examples/library_io_knihovny.zip");
      if (!r.ok) return;
      bytes = new Uint8Array(await r.arrayBuffer());
      pack = { source: "library.io" };
    }
    for (const d of await fusionArchiveXml(bytes)) {
      if (!/\.(lbr|sch)$/i.test(d.name) || state.files.has(d.name)) continue;
      try {
        addLibraryFile(d.name, d.text, false);
        state.files.get(d.name).builtin = pack.source || "vestavěné";
      } catch (e) {
        console.warn(d.name, e);
      }
    }
  } catch (e) {
    console.warn("vestavěné knihovny", e);
  }
}

async function init() {
  initTabs();
  $("help-view").innerHTML = HELP;
  $("lio-bookmarklet").href = libraryIoBookmarklet();
  $("lio-bookmarklet").onclick = (e) => {
    e.preventDefault();
    alert("Tenhle odkaz přetáhni myší na lištu záložek a klikni na něj až na library.io (na stránce s tvými knihovnami).");
  };
  $("ai-model").textContent = MODEL;
  $("editor").value = getSetting("text", "") || "";
  const key = getSetting("apikey");
  if (key) {
    $("ai-key").value = key;
    $("ai-remember").checked = true;
  }
  settingsFromText();
  for (const s of await listStoredLibs()) {
    try {
      addLibraryFile(s.fileName, s.text, false);
    } catch (e) {
      console.warn(s.fileName, e);
    }
  }
  await loadBundledLibs();
  rebuildLibraries();
  state.template = await getTemplate();
  renderTemplate();
  for (const [id, key] of [["pr-mirror", "mirror"], ["pr-caption", "caption"]]) {
    const v = getSetting("print." + key);
    if (v !== null) $(id).checked = v === "1";
    $(id).addEventListener("change", () => setSetting("print." + key, $(id).checked ? "1" : "0"));
  }
  const al = getSetting("print.align");
  if (al) $("pr-align").value = al;
  $("pr-align").addEventListener("change", () => setSetting("print.align", $("pr-align").value));

  const drop = $("drop");
  drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    drop.classList.add("over");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    onFiles([...e.dataTransfer.files]);
  });
  drop.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") $("file-libs").click();
  });
  $("file-libs").addEventListener("change", (e) => {
    const files = [...e.target.files]; // the FileList is live – copy before resetting the input
    e.target.value = "";
    onFiles(files);
  });
  if (window.matchMedia("(pointer: coarse)").matches) $("file-libs").removeAttribute("accept"); // phone pickers hide unknown extensions
  $("search").addEventListener("input", renderResults);
  $("editor").addEventListener("input", saveText);
  $("editor").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      generateNow();
    }
  });
  for (const id of ["set-w", "set-h", "set-width", "set-clear", "set-gap", "set-single", "set-author"]) $(id).addEventListener("change", settingsToText);
  $("btn-generate").onclick = async () => {
    await generateNow();
    if (isPhone() && state.result) showTab("board"); // on a phone show the result straight away
  };
  $("btn-example").onclick = loadExample;
  $("btn-help").onclick = () => {
    document.querySelector('.tabs button[data-tab="help"]').hidden = false;
    showTab("help");
  };
  initSettingsUi();
  $("dl-zip").onclick = downloadAll;
  $("dl-f3z").onclick = downloadF3z;
  $("dl-pdf-sch").onclick = () => downloadPdf("schema");
  $("dl-pdf-cu").onclick = () => downloadPdf("copper");
  $("dl-pdf-as").onclick = () => downloadPdf("assembly");
  $("dl-sch").onclick = () => state.result && download(`${state.result.name}.sch`, state.result.sch, "application/xml");
  $("dl-brd").onclick = () => state.result && download(`${state.result.name}.brd`, state.result.brd, "application/xml");
  $("dl-bom").onclick = () => state.result && download(`${state.result.name}_rozpiska.csv`, state.result.bomCsv, "text/csv;charset=utf-8");
  $("btn-copy-prompt").onclick = copyPrompt;
  $("btn-ai").onclick = runAi;
  if ($("editor").value.trim() && state.files.size) generateNow();
  registerOffline();
}

/** PWA: cache the app for offline use + "install to home screen" (only over http(s); a double-clicked file has no worker). */
function registerOffline() {
  if (!("serviceWorker" in navigator) || !/^https?:$/.test(location.protocol)) return;
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

init();
