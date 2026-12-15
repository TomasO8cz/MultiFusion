// Persistence in the browser: uploaded libraries in IndexedDB (they can be large),
// the description and settings in localStorage. Nothing leaves the computer.

const DB = "dps-studio";
const STORE = "libs";

function open() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB není k dispozici"));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "fileName" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const st = t.objectStore(STORE);
    const res = fn(st);
    t.oncomplete = () => resolve(res && "result" in res ? res.result : undefined);
    t.onerror = () => reject(t.error);
  });
}

const TEMPLATE_KEY = "\u0000template.f3z";

export async function listStoredLibs() {
  try {
    return ((await tx("readonly", (st) => st.getAll())) || []).filter((x) => x.fileName !== TEMPLATE_KEY);
  } catch {
    return [];
  }
}

/** The user's own .f3z used as the template for .f3z output (bytes stay in this browser). */
export async function putTemplate(name, bytes) {
  try {
    await tx("readwrite", (st) => st.put({ fileName: TEMPLATE_KEY, name, bytes, added: Date.now() }));
  } catch {
    /* session only */
  }
}

export async function getTemplate() {
  try {
    const all = (await tx("readonly", (st) => st.getAll())) || [];
    const t = all.find((x) => x.fileName === TEMPLATE_KEY);
    return t ? { name: t.name, bytes: new Uint8Array(t.bytes) } : null;
  } catch {
    return null;
  }
}

export async function putStoredLib(fileName, text) {
  try {
    await tx("readwrite", (st) => st.put({ fileName, text, added: Date.now() }));
  } catch {
    /* private mode etc. – libraries stay for this session only */
  }
}

export async function deleteStoredLib(fileName) {
  try {
    await tx("readwrite", (st) => st.delete(fileName));
  } catch {
    /* ignore */
  }
}

export function getSetting(key, def = null) {
  try {
    const v = localStorage.getItem("dps." + key);
    return v === null ? def : v;
  } catch {
    return def;
  }
}

export function setSetting(key, value) {
  try {
    if (value === null || value === undefined) localStorage.removeItem("dps." + key);
    else localStorage.setItem("dps." + key, value);
  } catch {
    /* ignore */
  }
}
