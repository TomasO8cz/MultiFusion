// "AI návrh": turning an assignment (PDF / picture of the schematic) into the circuit description,
// using only parts from the user's libraries.
//  * Without an API key: the app builds a prompt to paste into Claude together with the PDF.
//  * With the user's own Anthropic API key: the app calls the Messages API directly from the browser.

import { buildCatalog } from "./library.js";
import { SCHOOL_RULES } from "./design.js";

export const MODEL = "claude-opus-5-5";

export const FORMAT_HELP = `Formát popisu (jeden příkaz na řádek, # = komentář):
title <název úlohy>
board <šířka>x<výška>            # rozměr desky v mm (maximální rozměr ze zadání)
rules width=40mil clearance=40mil  # šířka spojů a izolační mezera
part <OZNAČENÍ> <součástka>[:<varianta/pouzdro>] [hodnota] [lib=<knihovna>] [edge]
net <SÍŤ>: <OZNAČENÍ>.<pin> <OZNAČENÍ>.<pin> ...
- <součástka> a <varianta> piš PŘESNĚ podle katalogu (rozlišuj velká/malá písmena).
- piny piš podle názvů pinů z katalogu (nebo číslem plošky pouzdra).
- "edge" = součástka patří na okraj desky (svorkovnice, konektory napájení a vstupů/výstupů).
- hodnoty s mezerou dej do uvozovek: "LED zelená".`;

function schoolRulesText(rules = SCHOOL_RULES) {
  return `Školní pravidla pro DPS (dodrž je, pokud zadání neříká jinak):
- deska maximálně v rozměru ze zadání; napájení a vstupy/výstupy přes svorkovnici nebo 2 plošky na okraji desky (označ "edge").
- šířka spojů i izolační mezera ${rules.widthMil} mil.
- rezistory v pouzdru 0207/10 (pokud nemají výkon nad 0,6 W).
- kondenzátory podle skutečné součástky (rozteč vývodů a průměr).
- jednostranná deska (spoje ve vrstvě Bottom), propojky jen jako rovné drátové propojky (to řeší až návrh desky).
- u všech rezistorů a kondenzátorů uveď hodnotu (kvůli rozpisce).`;
}

/** Compact catalog of the user's parts for the prompt. */
export function catalogText(libraries, { maxEntries = 800, maxPins = 48 } = {}) {
  const cat = buildCatalog(libraries).filter((e) => e.hasPackage);
  const lines = [];
  for (const e of cat.slice(0, maxEntries)) {
    const devs = e.devices
      .filter((d) => d.package)
      .map((d) => (d.name ? `${d.name}=${d.package}` : `""=${d.package}`))
      .join(", ");
    const pins = e.pins.map((p) => (e.ds.gates.length > 1 ? `${p.gate}.${p.pin}` : p.pin));
    const pinText = pins.length > maxPins ? pins.slice(0, maxPins).join(" ") + ` … (+${pins.length - maxPins})` : pins.join(" ");
    const desc = e.ds.description ? ` – ${e.ds.description.slice(0, 90)}` : "";
    lines.push(`${e.lib.name} | ${e.ds.name} | ${devs} | piny: ${pinText}${desc}`);
  }
  const more = cat.length > maxEntries ? `\n(… a dalších ${cat.length - maxEntries} součástek)` : "";
  return `knihovna | součástka | varianty (varianta=pouzdro) | piny – popis\n${lines.join("\n")}${more}`;
}

export function buildPrompt(libraries, { notes = "", rules } = {}) {
  return `Jsi zkušený konstruktér DPS. Ze zadání (přiložené PDF / obrázek schématu) sestav popis zapojení pro generátor návrhu DPS do Fusion Electronics.

Postup:
1. Najdi v zadání schéma, seznam součástek a požadavky na desku (rozměr, pouzdra).
2. Každou součástku namapuj na součástku z MÉHO KATALOGU níže – nic jiného nepoužívej. Když se nic nehodí, napiš to jako komentář (# CHYBÍ: …) a vynech ji.
3. Pečlivě přepiš všechna propojení ze schématu do sítí (net). Každý pin smí být jen v jedné síti. Sítě pojmenuj srozumitelně (VCC, GND, OUT1 …).
4. Zkontroluj, že žádný vývod nezůstal nezapojený omylem.

${FORMAT_HELP}

${schoolRulesText(rules)}
${notes ? `\nPoznámky k zadání:\n${notes}\n` : ""}
Odpověz POUZE popisem v bloku \`\`\`text … \`\`\` – bez dalšího komentáře.

MŮJ KATALOG SOUČÁSTEK:
${catalogText(libraries)}`;
}

/** Pull the description out of a reply (code fence if present). */
export function extractDescription(reply) {
  const m = /```(?:text|txt|dps)?\s*\n([\s\S]*?)```/i.exec(reply);
  return (m ? m[1] : reply).trim() + "\n";
}

function toBase64(bytes) {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(s);
}

/**
 * Call the Claude API from the browser with the user's own key.
 * file: {name, type, bytes: Uint8Array} (PDF or image), optional.
 */
export async function askClaude({ apiKey, prompt, file, signal }) {
  const content = [];
  if (file) {
    const data = toBase64(file.bytes);
    if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
      content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data } });
    } else {
      const media = /\.png$/i.test(file.name) ? "image/png" : /\.(jpe?g)$/i.test(file.name) ? "image/jpeg" : file.type;
      content.push({ type: "image", source: { type: "base64", media_type: media, data } });
    }
  }
  content.push({ type: "text", text: prompt });
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2026-10-21",
      "anthropic-beta": "server-side-fallback-2026-07-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: "high" },
      fallbacks: "default",
      messages: [{ role: "user", content }],
    }),
  });
  let body;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const msg = body && body.error ? body.error.message : `HTTP ${res.status}`;
    if (res.status === 401) throw new Error("API klíč nebyl přijat (401). Zkontroluj ho v console.anthropic.com.");
    if (res.status === 429) throw new Error("Moc požadavků najednou (429) – zkus to za chvíli.");
    throw new Error(`Claude API: ${msg}`);
  }
  if (body.stop_reason === "refusal") throw new Error("Claude požadavek odmítl zpracovat.");
  const text = (body.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  if (!text.trim()) throw new Error("Claude nevrátil žádný text.");
  if (body.stop_reason === "max_tokens") throw new Error("Odpověď byla useknutá (příliš dlouhá).");
  return text;
}
