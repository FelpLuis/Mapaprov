// Estado dos projetos, desfazer/refazer e salvamento automático no navegador (IndexedDB, sem o limite de ~5 MB do localStorage)
const KEY = 'fiber3d.project.v1';   // versão antiga (localStorage), migrada automaticamente
const MAX_HISTORY = 60;

export function uid(prefix = 'x') {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function emptyProject(name = 'Projeto FTTH Cubatão') {
  const g = { id: uid('g'), name, visible: true };
  return { format: 'fiber3d', version: 2, name, created: new Date().toISOString(), groups: [g], activeGroup: g.id, elements: [], cables: [], refs: [], overlays: [] };
}

// v2: vários projetos abertos ao mesmo tempo ("groups"); cada elemento/cabo tem pid = projeto ao qual pertence
function normalize(p) {
  const out = { ...emptyProject(), ...p };
  if (!Array.isArray(p?.groups) || !p.groups.length) out.groups = [{ id: uid('g'), name: p?.name || 'Projeto', visible: true }];
  for (const k of ['elements', 'cables', 'refs', 'overlays', 'groups']) if (!Array.isArray(out[k])) out[k] = [];
  if (!out.groups.length) out.groups = [{ id: uid('g'), name: out.name || 'Projeto', visible: true }];
  const ids = new Set(out.groups.map((g) => g.id));
  const first = out.groups[0].id;
  if (!ids.has(out.activeGroup)) out.activeGroup = first;
  for (const e of out.elements) if (!ids.has(e.pid)) e.pid = first;
  for (const c of out.cables) {
    if (!ids.has(c.pid)) c.pid = first;
    if (!Array.isArray(c.nodes) || c.nodes.length !== c.coords.length) c.nodes = c.coords.map((_, i) => (c.nodes && c.nodes[i]) || null);
  }
  out.version = 2;
  return out;
}

/* ---------------------------------------------------------------- IndexedDB ---------------------------------------------------------------- */
let dbp = null;
function db() {
  dbp ||= new Promise((resolve, reject) => {
    const r = indexedDB.open('fiber3d', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
async function idbGet(key) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const r = d.transaction('kv').objectStore('kv').get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function idbSet(key, value) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('kv', 'readwrite');
    t.objectStore('kv').put(value, key);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

class Store {
  constructor() {
    this.project = emptyProject();
    this.history = [];
    this.future = [];
    this.listeners = new Set();
    this.lastSaveError = null;
    this.dirty = false;      // há edições ainda não salvas
    this.edits = 0;          // quantas edições desde o último "Salvar edições"
    this.savedAt = null;
  }

  // carrega do IndexedDB (ou migra do localStorage da versão anterior)
  async init() {
    let raw = null;
    try { raw = await idbGet('project'); } catch { /* IndexedDB indisponível */ }
    let migrated = false;
    if (!raw) {
      try { raw = localStorage.getItem(KEY); migrated = !!raw; } catch { /* ignore */ }
    }
    if (raw) {
      try { this.project = normalize(typeof raw === 'string' ? JSON.parse(raw) : raw); } catch { /* arquivo corrompido: começa vazio */ }
    }
    if (migrated) {
      try { await idbSet('project', JSON.stringify(this.project)); localStorage.removeItem(KEY); } catch { /* fica no localStorage */ }
    }
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  // chame ANTES de alterar o projeto
  checkpoint() {
    this.edits++;
    this.history.push(JSON.stringify(this.project));
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.future = [];
  }

  // chame DEPOIS de alterar. NÃO grava: as edições ficam pendentes até o usuário clicar em "Salvar edições"
  changed(what = 'all') {
    this.dirty = true;
    for (const fn of this.listeners) fn(what);
  }

  // grava no navegador (botão "Salvar edições" / Ctrl+S)
  async save() {
    const json = JSON.stringify(this.project);
    try {
      await idbSet('project', json);
      this.lastSaveError = null;
      this.dirty = false;
      this.edits = 0;
      this.savedAt = new Date();
      for (const fn of this.listeners) fn('saved');
    } catch (e) {
      try { localStorage.setItem(KEY, json); this.lastSaveError = null; this.dirty = false; this.edits = 0; this.savedAt = new Date(); for (const fn of this.listeners) fn('saved'); return; } catch { /* sem espaço */ }
      this.lastSaveError = e;
      for (const fn of this.listeners) fn('save-error');
    }
  }

  // volta ao último estado salvo (descarta as edições pendentes)
  async discard() {
    let raw = null;
    try { raw = await idbGet('project'); } catch { /* ignore */ }
    if (!raw) { try { raw = localStorage.getItem(KEY); } catch { /* ignore */ } }
    this.project = raw ? normalize(typeof raw === 'string' ? JSON.parse(raw) : raw) : emptyProject();
    this.history = []; this.future = [];
    this.dirty = false; this.edits = 0;
    for (const fn of this.listeners) fn('all');
  }

  undo() {
    if (!this.history.length) return false;
    this.future.push(JSON.stringify(this.project));
    this.project = normalize(JSON.parse(this.history.pop()));
    this.changed();
    return true;
  }

  redo() {
    if (!this.future.length) return false;
    this.history.push(JSON.stringify(this.project));
    this.project = normalize(JSON.parse(this.future.pop()));
    this.changed();
    return true;
  }

  replace(project) {
    this.checkpoint();
    this.project = normalize(project);
    this.changed();
  }

  el(id) { return this.project.elements.find((e) => e.id === id); }
  cable(id) { return this.project.cables.find((c) => c.id === id); }

  // cabos que chegam/passam por um elemento
  cablesAt(id) { return this.project.cables.filter((c) => c.nodes.includes(id)); }

  removeElement(id) {
    const p = this.project;
    p.elements = p.elements.filter((e) => e.id !== id);
    for (const c of p.cables) c.nodes = c.nodes.map((n) => (n === id ? null : n));
  }

  removeCable(id) {
    const p = this.project;
    p.cables = p.cables.filter((c) => c.id !== id);
    // remove fusões que usavam o cabo
    for (const e of p.elements) {
      if (Array.isArray(e.props?.fusoes)) e.props.fusoes = e.props.fusoes.filter(([a, b]) => !a.startsWith(`c:${id}:`) && !b.startsWith(`c:${id}:`));
    }
  }

  moveElement(id, lngLat) {
    const e = this.el(id);
    if (!e) return;
    e.lng = lngLat[0]; e.lat = lngLat[1];
    for (const c of this.project.cables) c.nodes.forEach((n, i) => { if (n === id) c.coords[i] = [e.lng, e.lat]; });
  }

  /* --------------------------- projetos abertos ao mesmo tempo --------------------------- */
  group(id) { return this.project.groups.find((g) => g.id === id); }
  get active() { return this.group(this.project.activeGroup) || this.project.groups[0]; }

  addGroup(name) {
    const g = { id: uid('g'), name: name || `Projeto ${this.project.groups.length + 1}`, visible: true };
    this.project.groups.push(g);
    return g;
  }

  removeGroup(id) {
    const p = this.project;
    for (const c of p.cables.filter((x) => x.pid === id)) this.removeCable(c.id);
    for (const e of p.elements.filter((x) => x.pid === id)) this.removeElement(e.id);
    p.groups = p.groups.filter((g) => g.id !== id);
    if (!p.groups.length) p.groups.push({ id: uid('g'), name: 'Projeto', visible: true });
    if (!this.group(p.activeGroup)) p.activeGroup = p.groups[0].id;
  }
}

/**
 * Remove duplicados (ex.: o mesmo KMZ aberto duas vezes): elementos do mesmo tipo e nome a até 1 m,
 * e cabos com o mesmo traçado. Os cabos passam a apontar para o elemento que ficou.
 * Devolve { elements, cables } removidos.
 */
export function removeDuplicates(store) {
  const p = store.project;
  const cell = (e) => `${e.kind}|${(e.name || '').trim().toLowerCase()}|${e.lng.toFixed(5)}|${e.lat.toFixed(5)}`;
  const keep = new Map();
  const remap = new Map();
  const near = (a, b) => Math.abs(a.lng - b.lng) < 1e-5 && Math.abs(a.lat - b.lat) < 1e-5;
  for (const e of p.elements) {
    const k = cell(e);
    const prev = keep.get(k);
    if (prev && near(prev, e)) {
      remap.set(e.id, prev.id);
      // aproveita dados que só a cópia tinha
      for (const [kk, v] of Object.entries(e.props || {})) if (prev.props[kk] == null || prev.props[kk] === '') prev.props[kk] = v;
    } else keep.set(k, e);
  }
  if (remap.size) {
    p.elements = p.elements.filter((e) => !remap.has(e.id));
    for (const c of p.cables) c.nodes = c.nodes.map((n) => remap.get(n) || n);
  }
  const seen = new Set();
  const dupCables = [];
  for (const c of p.cables) {
    const k = c.coords.map(([x, y]) => `${x.toFixed(6)},${y.toFixed(6)}`).join(';');
    const kr = [...c.coords].reverse().map(([x, y]) => `${x.toFixed(6)},${y.toFixed(6)}`).join(';');
    if (seen.has(k) || seen.has(kr)) dupCables.push(c.id); else seen.add(k);
  }
  for (const id of dupCables) store.removeCable(id);
  return { elements: remap.size, cables: dupCables.length };
}

export const store = new Store();
