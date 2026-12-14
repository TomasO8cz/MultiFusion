// DPS Studio – browser UI.

import { loadLibraryFile, buildCatalog, searchCatalog } from "./library.js";
import { parseDesign, nextPartName, SCHOOL_RULES } from "./design.js";
import { generate } from "./generate.js";
import { boardSvg, schematicSvg } from "./preview.js";
import { makeZip } from "./zip.js";
import { buildPrompt, askClaude, extractDescription, MODEL } from "./ai.js";
import { listStoredLibs, putStoredLib, deleteStoredLib, getSetting, setSetting } from "./store.js";
import { EXAMPLE_LIB_NAME, EXAMPLE_LIB, EXAMPLE_TEXT } from "./examples.js";
import { fusionArchiveXml } from "./unzip.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const state = {
  files: new Map(), // fileName -> {text, kind, libraries, note}
  libraries: [],
  catalog: [],
  result: null,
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
      if (/\.(f3z|fsch|fbrd|flbr|fprj)$/i.test(f.name)) {
        // Fusion archive: take the EAGLE XML inside (a .sch carries symbols + packages, so prefer it)
        const all = await fusionArchiveXml(new Uint8Array(await f.arrayBuffer()));
        const good = all.filter((d) => /\.(sch|lbr)$/i.test(d.name));
        docs = (good.length ? good : all).map((d, i, arr) => ({ name: arr.length > 1 ? `${f.name} (${i + 1})` : f.name, text: d.text }));
        if (!docs.length) throw new Error("v archivu Fusionu není schéma ani knihovna");
      } else {
        docs = [{ name: f.name, text: await f.text() }];
      }
      for (const d of docs) {
        const r = addLibraryFile(d.name, d.text);
        const n = r.libraries.reduce((s, l) => s + l.devicesets.size, 0);
        msgs.push({ cls: "ok", msg: `${d.name}: ${r.libraries.length} knihoven, ${n} součástek` });
        if (r.note) msgs.push({ cls: "warn", msg: r.note });
      }
    } catch (e) {
      msgs.push({ cls: "err", msg: `${f.name}: ${e.message}` });
    }
  }
  rebuildLibraries();
  showMessages(msgs);
}

function renderLibs() {
  const ul = $("lib-list");
  ul.innerHTML = "";
  if (!state.files.size) {
    ul.innerHTML = `<li><small>Zatím žádná knihovna. Zkus <b>Ukázka</b> nahoře.</small></li>`;
    return;
  }
  for (const [fileName, f] of state.files) {
    const n = f.libraries.reduce((s, l) => s + l.devicesets.size, 0);
    const li = document.createElement("li");
    const names = f.kind === "lbr" ? "" : ` <small>(${f.libraries.length} knihoven)</small>`;
    li.innerHTML = `<span title="${esc(fileName)}">${esc(fileName)}${names}<br><small>${n} součástek</small></span>`;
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

function settingsFromText() {
  const d = parseDesign($("editor").value);
  $("set-w").value = d.board.w;
  $("set-h").value = d.board.h;
  $("set-width").value = round(d.rules.widthMil);
  $("set-clear").value = round(d.rules.clearanceMil);
  $("set-gap").value = round(d.rules.gapMm);
  $("set-single").checked = d.rules.singleSided;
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

function generateNow() {
  saveText();
  if (!state.libraries.length) {
    showMessages([{ cls: "err", msg: "Nejdřív nahraj knihovnu (.lbr z Fusionu) – nebo klikni na Ukázka." }]);
    return;
  }
  let res;
  try {
    res = generate($("editor").value, state.libraries);
  } catch (e) {
    console.error(e);
    showMessages([{ cls: "err", msg: `Chyba generátoru: ${e.message}` }]);
    return;
  }
  state.result = res.ok ? res : null;
  const msgs = [
    ...res.errors.map((e) => ({ cls: "err", line: e.line, msg: e.msg })),
    ...res.warnings.map((w) => ({ cls: "warn", line: w.line, msg: w.msg })),
  ];
  if (res.ok) {
    const r = res.design.resolved;
    msgs.unshift({ cls: "ok", msg: `Hotovo: ${r.parts.length} součástek, ${r.nets.length} sítí – stáhni soubory vpravo.` });
  }
  showMessages(msgs);
  for (const id of ["dl-zip", "dl-sch", "dl-brd", "dl-bom"]) $(id).disabled = !res.ok;
  if (!res.ok) return;
  settingsFromText();
  $("board-view").className = "view";
  $("board-view").innerHTML = boardSvg(res);
  $("sch-view").className = "view";
  $("sch-view").innerHTML = schematicSvg(res);
  renderBom(res.bom);
  const total = res.airwires.reduce((s, a) => s + a.len, 0);
  $("stats").textContent = `${res.design.board.w} × ${res.design.board.h} mm · spoje (vzdušně) ${Math.round(total)} mm`;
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
1. File > Upload > Select Files: vyber .sch i .brd NAJEDNOU, nech zaškrtnuté
   "Create Electronics Design" a dej Upload. Schéma a deska zůstanou propojené.
2. Otevři desku: součástky jsou rozmístěné, spoje jsou zatím vzdušné (airwires).
   Pravidla školy (šířka spojů a izolační mezera) jsou už v desce – DRC je použije.
3. Spoje: ručně ve vrstvě Bottom. Autorouter: Top = N/A, Bottom = *.
   Propojky kresli rovně ve vrstvě Top, nikdy ne do díry jiné součástky.
4. DRC, pak tisk: Print > PDF, Mirror ano, Black ano, Solid ano, Caption ne,
   Portrait, zarovnání Top-left, okraj Left 10 mm a Top 10 mm.
`;

function downloadAll() {
  const r = state.result;
  if (!r) return;
  const zip = makeZip([
    { name: `${r.name}.sch`, data: r.sch },
    { name: `${r.name}.brd`, data: r.brd },
    { name: `${r.name}_rozpiska.csv`, data: r.bomCsv },
    { name: `${r.name}_zapojeni.txt`, data: $("editor").value },
    { name: "postup_ve_fusion.txt", data: FUSION_STEPS },
  ]);
  download(`${r.name}.zip`, zip, "application/zip");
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
<p>Aplikace kreslí jen součástkami, které máš v knihovnách ve Fusionu – stejná pouzdra, značky i 3D modely.</p>
<ol>
<li>Ve Fusionu otevři v Data Panelu knihovnu (dvojklik).</li>
<li><b>File &gt; Export</b> a vyber formát <b>EAGLE</b> (soubor <code>.lbr</code>).</li>
<li>Soubor přetáhni sem do pole <b>Knihovny</b>. Knihovny zůstanou uložené v tomto prohlížeči.</li>
</ol>
<p>Jde to i se schématem (<code>.sch</code>) – použijí se součástky, které v něm jsou.</p>
<h3>2. Zapojení</h3>
<p>Napiš ho ručně, poskládej z hledání vlevo, nebo ho nech napsat Clauda ze zadání (karta <b>AI návrh</b>).</p>
<pre>title Blikač s NE555
board 70x50                      # rozměr desky v mm
rules width=40mil clearance=40mil
part X1  SVORKA-2  9V edge       # edge = na okraj desky
part R1  R-EU_:0207/10  1k       # součástka:pouzdro hodnota
part IO1 NE555:DIL8
net VCC: X1.1 R1.1 IO1.VCC IO1.RES
net GND: X1.2 IO1.GND</pre>
<p>Pin piš jménem (<code>IO1.VCC</code>) nebo číslem plošky (<code>IO1.8</code>). U součástky s více hradly <code>IC1.A.OUT</code>.
Napájecí piny (např. GND, VCC u logiky) se připojí k síti stejného jména samy.</p>
<h3>3. Fusion</h3>
<ol>
<li>Stáhni <b>vše (.zip)</b> a rozbal.</li>
<li>Ve Fusionu <b>File &gt; Upload</b>, vyber <code>.sch</code> i <code>.brd</code> najednou a nech zaškrtnuté <b>Create Electronics Design</b>.</li>
<li>Deska má rozmístěné součástky, vzdušné spoje a pravidla školy (40 mil). Spoje veď ve vrstvě <b>Bottom</b>; autorouter: Top = N/A, Bottom = *. Propojky rovně ve vrstvě Top.</li>
<li>DRC, pak tisk: Print &gt; PDF, Mirror, Black, Solid, bez Caption, Portrait, Top-left, okraj 10 mm vlevo a nahoře.</li>
</ol>
<h3>Rozpiska</h3>
<p>Karta <b>Rozpiska</b> a soubor <code>_rozpiska.csv</code> (otevře se v Excelu).</p>`;

// ----------------------------------------------------------------------------- init
function initTabs() {
  for (const b of document.querySelectorAll(".tabs button")) {
    b.onclick = () => {
      for (const x of document.querySelectorAll(".tabs button")) x.classList.toggle("active", x === b);
      for (const body of document.querySelectorAll(".tab-body")) body.hidden = body.dataset.body !== b.dataset.tab;
    };
  }
}

function showTab(name) {
  document.querySelector(`.tabs button[data-tab="${name}"]`).click();
}

function loadExample() {
  addLibraryFile(EXAMPLE_LIB_NAME, EXAMPLE_LIB);
  rebuildLibraries();
  $("editor").value = EXAMPLE_TEXT;
  settingsFromText();
  generateNow();
  showTab("board");
}

async function init() {
  initTabs();
  $("help-view").innerHTML = HELP;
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
  rebuildLibraries();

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
  $("search").addEventListener("input", renderResults);
  $("editor").addEventListener("input", saveText);
  $("editor").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      generateNow();
    }
  });
  for (const id of ["set-w", "set-h", "set-width", "set-clear", "set-gap", "set-single"]) $(id).addEventListener("change", settingsToText);
  $("btn-generate").onclick = generateNow;
  $("btn-example").onclick = loadExample;
  $("btn-help").onclick = () => showTab("help");
  $("dl-zip").onclick = downloadAll;
  $("dl-sch").onclick = () => state.result && download(`${state.result.name}.sch`, state.result.sch, "application/xml");
  $("dl-brd").onclick = () => state.result && download(`${state.result.name}.brd`, state.result.brd, "application/xml");
  $("dl-bom").onclick = () => state.result && download(`${state.result.name}_rozpiska.csv`, state.result.bomCsv, "text/csv;charset=utf-8");
  $("btn-copy-prompt").onclick = copyPrompt;
  $("btn-ai").onclick = runAi;
  if (!state.files.size) showTab("help");
  else if ($("editor").value.trim()) generateNow();
}

init();
