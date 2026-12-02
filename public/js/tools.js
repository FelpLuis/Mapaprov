// Ferramentas de análise: coordenadas UTM (SIRGAS 2000), leitura de coordenadas, viabilidade,
// localização de rompimento (OTDR), área e importação de pontos (CSV / GeoJSON / Shapefile)
import { dist, lerp } from './geo.js';

/* -------------------------------------------- UTM (SIRGAS 2000 ≈ WGS84, elipsoide GRS80) -------------------------------------------- */
const A = 6378137, F = 1 / 298.257222101, K0 = 0.9996;
const E2 = F * (2 - F), EP2 = E2 / (1 - E2);
const RAD = Math.PI / 180;

export function toUTM(lat, lng) {
  const zone = Math.floor((lng + 180) / 6) + 1;
  const lon0 = (zone - 1) * 6 - 180 + 3;
  const phi = lat * RAD, lam = (lng - lon0) * RAD;
  const N = A / Math.sqrt(1 - E2 * Math.sin(phi) ** 2);
  const T = Math.tan(phi) ** 2, C = EP2 * Math.cos(phi) ** 2, Aa = Math.cos(phi) * lam;
  const M = A * ((1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256) * phi - (3 * E2 / 8 + 3 * E2 ** 2 / 32 + 45 * E2 ** 3 / 1024) * Math.sin(2 * phi)
    + (15 * E2 ** 2 / 256 + 45 * E2 ** 3 / 1024) * Math.sin(4 * phi) - (35 * E2 ** 3 / 3072) * Math.sin(6 * phi));
  const x = K0 * N * (Aa + (1 - T + C) * Aa ** 3 / 6 + (5 - 18 * T + T ** 2 + 72 * C - 58 * EP2) * Aa ** 5 / 120) + 500000;
  let y = K0 * (M + N * Math.tan(phi) * (Aa ** 2 / 2 + (5 - T + 9 * C + 4 * C ** 2) * Aa ** 4 / 24 + (61 - 58 * T + T ** 2 + 600 * C - 330 * EP2) * Aa ** 6 / 720));
  if (lat < 0) y += 10000000;
  const bands = 'CDEFGHJKLMNPQRSTUVWX';
  const band = bands[Math.max(0, Math.min(19, Math.floor((lat + 80) / 8)))];
  return { zone, band, south: lat < 0, e: x, n: y };
}

export function fromUTM(zone, south, e, n) {
  const x = e - 500000, y = south ? n - 10000000 : n;
  const lon0 = (zone - 1) * 6 - 180 + 3;
  const M = y / K0;
  const mu = M / (A * (1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const phi1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const N1 = A / Math.sqrt(1 - E2 * Math.sin(phi1) ** 2);
  const T1 = Math.tan(phi1) ** 2, C1 = EP2 * Math.cos(phi1) ** 2;
  const R1 = A * (1 - E2) / (1 - E2 * Math.sin(phi1) ** 2) ** 1.5;
  const D = x / (N1 * K0);
  const lat = phi1 - (N1 * Math.tan(phi1) / R1) * (D ** 2 / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 ** 2 - 9 * EP2) * D ** 4 / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 ** 2 - 252 * EP2 - 3 * C1 ** 2) * D ** 6 / 720);
  const lon = (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 ** 2 + 8 * EP2 + 24 * T1 ** 2) * D ** 5 / 120) / Math.cos(phi1);
  return [lon0 + lon / RAD, lat / RAD];
}

export function fmtUTM(lat, lng) {
  const u = toUTM(lat, lng);
  const f = (v) => Math.round(v).toLocaleString('pt-BR');
  return `UTM ${u.zone}${u.band} ${f(u.e)} E ${f(u.n)} N`;
}

/**
 * Lê uma coordenada digitada: decimal ("-23.8911, -46.4253"), graus/min/seg (23°53'28"S 46°25'31"O)
 * ou UTM ("23K 357000 7357000", "357000 7357000" = zona 23 Sul). Devolve [lng, lat] ou null.
 */
export function parseCoordinate(text) {
  const t = String(text || '').trim().toUpperCase();
  // UTM com zona: 23K 357000 7357000 / 23S 357000 7357000
  let m = /^(\d{1,2})\s*([C-X])?\s+(\d{5,7}(?:[.,]\d+)?)\s*E?[\s,;]+(\d{6,8}(?:[.,]\d+)?)\s*N?$/.exec(t);
  if (m) {
    const zone = +m[1], south = m[2] ? m[2] < 'N' || m[2] === 'S' : true;
    return fromUTM(zone, south, +m[3].replace(',', '.'), +m[4].replace(',', '.'));
  }
  // UTM sem zona (Cubatão = 23 Sul)
  m = /^(\d{6}(?:[.,]\d+)?)\s*E?[\s,;]+(\d{7}(?:[.,]\d+)?)\s*N?$/.exec(t);
  if (m) return fromUTM(23, true, +m[1].replace(',', '.'), +m[2].replace(',', '.'));
  // graus, minutos e segundos
  const dmsRe = /(\d{1,3})\s*[°º:\s]\s*(\d{1,2})\s*['’:\s]\s*(\d{1,2}(?:[.,]\d+)?)\s*["”]?\s*([NSLEOW])/g;
  const parts = [...t.matchAll(dmsRe)];
  if (parts.length === 2) {
    const val = (p) => (+p[1] + +p[2] / 60 + +p[3].replace(',', '.') / 3600) * (/[SOW]/.test(p[4]) ? -1 : 1);
    const a = parts.map((p) => ({ v: val(p), lat: /[NS]/.test(p[4]) }));
    const lat = a.find((x) => x.lat)?.v, lng = a.find((x) => !x.lat)?.v;
    if (lat != null && lng != null) return [lng, lat];
  }
  // decimal
  // decimal (aceita vírgula decimal: "-23,8911 -46,4253")
  m = /^(-?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(t.replace(/(\d),(\d)/g, '$1.$2'));
  if (m) {
    let a = +m[1], b = +m[2];
    // veio longitude primeiro? (latitude no Brasil fica entre -34 e +6)
    const isLat = (v) => v >= -34 && v <= 6;
    if ((Math.abs(a) > 90 && Math.abs(b) <= 90) || (!isLat(a) && isLat(b))) [a, b] = [b, a];
    if (Math.abs(a) <= 90 && Math.abs(b) <= 180) return [b, a];
  }
  return null;
}

/* ------------------------------------------------------------- área ------------------------------------------------------------- */
export function polygonArea(coords) {
  if (coords.length < 3) return 0;
  const lat0 = coords.reduce((t, c) => t + c[1], 0) / coords.length;
  const kx = 6371008.8 * RAD * Math.cos(lat0 * RAD), ky = 6371008.8 * RAD;
  let s = 0;
  for (let i = 0; i < coords.length; i++) {
    const [x1, y1] = coords[i], [x2, y2] = coords[(i + 1) % coords.length];
    s += x1 * kx * (y2 * ky) - x2 * kx * (y1 * ky);
  }
  return Math.abs(s) / 2;
}
export const fmtArea = (m2) => (m2 >= 10000 ? `${(m2 / 10000).toFixed(2).replace('.', ',')} ha (${Math.round(m2).toLocaleString('pt-BR')} m²)` : `${Math.round(m2).toLocaleString('pt-BR')} m²`);

/* ---------------------------------------------------- localizar rompimento (OTDR) ---------------------------------------------------- */
/**
 * Caminha pelo cabo a partir do vértice "fromIndex" até completar "meters" de FIBRA.
 * A fibra é mais longa que o traçado: catenária (aéreo) + excesso da fibra no tubo + reservas técnicas no caminho.
 * Devolve { point, along (m de traçado), remaining (m que sobraram além do fim do cabo), endNode }.
 */
export function locateOnCable(project, cable, fromIndex, meters, { catenaria = 0.03, excesso = 0 } = {}) {
  const coords = fromIndex === 0 ? cable.coords : [...cable.coords].reverse();
  const nodes = fromIndex === 0 ? cable.nodes : [...cable.nodes].reverse();
  const aerial = cable.props.lancamento !== 'subterraneo';
  const factor = (1 + (aerial ? catenaria : 0)) * (1 + excesso);
  const byId = new Map(project.elements.map((e) => [e.id, e]));
  let left = meters, along = 0;
  for (let i = 1; i < coords.length; i++) {
    // reserva técnica no vértice de saída consome fibra sem andar no mapa
    const res = byId.get(nodes[i - 1]);
    if (i > 1 && res?.kind === 'reserva') {
      const m = Number(res.props.metros) || 0;
      if (left <= m) return { point: coords[i - 1], along, remaining: 0, inReserve: res.name };
      left -= m;
    }
    const seg = dist(coords[i - 1], coords[i]);
    const fib = seg * factor;
    if (left <= fib) {
      const t = left / fib;
      return { point: lerp(coords[i - 1], coords[i], t), along: along + seg * t, remaining: 0 };
    }
    left -= fib;
    along += seg;
  }
  return { point: coords[coords.length - 1], along, remaining: left, endNode: nodes[nodes.length - 1] };
}

/* ------------------------------------------------------------ viabilidade ------------------------------------------------------------ */
// CTOs mais próximas de um ponto, com portas livres e drop estimado (trajeto pela rua ≈ 1,3 × linha reta + 15 m de sobra)
export function viability(project, point, { radius = 300, max = 8, visibleIds = null } = {}) {
  const out = [];
  for (const e of project.elements) {
    if (e.kind !== 'cto' || (visibleIds && !visibleIds.has(e.id))) continue;
    const d = dist(point, [e.lng, e.lat]);
    if (d > radius) continue;
    const usadas = project.cables.filter((c) => c.props.tipo === 'drop' && c.nodes.includes(e.id)).length;
    const total = Number(e.props.portas) || 0;
    out.push({ cto: e, dist: d, drop: Math.round(d * 1.3 + 15), usadas, total, livres: Math.max(0, total - usadas) });
  }
  out.sort((a, b) => (b.livres > 0) - (a.livres > 0) || a.dist - b.dist);
  return out.slice(0, max);
}

/* ------------------------------------------------- importar pontos (CSV / GeoJSON / SHP) ------------------------------------------------- */
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

export function parseCSV(text) {
  const first = text.split(/\r?\n/)[0] || '';
  const delim = [';', ',', '\t', '|'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = (rows.shift() || []).map((x) => x.trim());
  return { head, rows: rows.filter((r) => r.some((c) => c.trim())) };
}

const pick = (head, names) => head.findIndex((h) => names.includes(norm(h)));

// transforma CSV em feições GeoJSON de ponto (colunas lat/lon, ou UTM este/norte com zona)
export function csvToFeatures(text, { zone = 23, south = true } = {}) {
  const { head, rows } = parseCSV(text);
  const iLat = pick(head, ['lat', 'latitude', 'y_lat']), iLng = pick(head, ['lon', 'lng', 'long', 'longitude', 'x_lon']);
  const iE = pick(head, ['e', 'este', 'leste', 'easting', 'utm_e', 'x', 'coord_x']), iN = pick(head, ['n', 'norte', 'northing', 'utm_n', 'y', 'coord_y']);
  const iCoord = pick(head, ['coordenada', 'coordenadas', 'coord', 'localizacao', 'latlng', 'lat_lng']);
  const feats = [];
  for (const r of rows) {
    let ll = null;
    const num = (v) => Number(String(v).trim().replace(/\s/g, '').replace(',', '.'));
    if (iLat >= 0 && iLng >= 0) ll = [num(r[iLng]), num(r[iLat])];
    else if (iE >= 0 && iN >= 0) {
      const e = num(r[iE]), n = num(r[iN]);
      ll = Math.abs(e) > 1000 ? fromUTM(zone, south, e, n) : [e, n];
    } else if (iCoord >= 0) ll = parseCoordinate(r[iCoord]);
    if (!ll || !isFinite(ll[0]) || !isFinite(ll[1])) continue;
    feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: ll }, properties: Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])) });
  }
  return { features: feats, columns: head, skipped: rows.length - feats.length };
}

// nome do ponto a partir das colunas mais comuns
export function featureName(props) {
  const keys = Object.keys(props || {});
  const k = keys.find((x) => ['nome', 'name', 'numero', 'num', 'plaqueta', 'id_poste', 'codigo', 'cod', 'id', 'identificador', 'descricao'].includes(norm(x)));
  return k ? String(props[k]) : '';
}

export async function readShapefile(file) {
  if (!window.shp) {
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = new URL('../vendor/shp.min.js', import.meta.url).href;
      s.onload = res; s.onerror = () => rej(new Error('não foi possível carregar o leitor de Shapefile'));
      document.head.appendChild(s);
    });
  }
  const gj = await window.shp(await file.arrayBuffer());
  const list = Array.isArray(gj) ? gj : [gj];
  return list.flatMap((x) => x.features || []);
}

/* ----------------------------------------------- ponto do cabo mais próximo de um local ----------------------------------------------- */
// devolve { i (índice do vértice final do trecho), t (0–1 ao longo do trecho), dist (m), point, vertex (vértice mais próximo), vdist }
export function nearestOnLine(coords, P) {
  const kx = 6371008.8 * RAD * Math.cos(P[1] * RAD), ky = 6371008.8 * RAD;
  let best = { i: 1, t: 0, dist: Infinity, point: coords[0] };
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i];
    const ax = (a[0] - P[0]) * kx, ay = (a[1] - P[1]) * ky, bx = (b[0] - P[0]) * kx, by = (b[1] - P[1]) * ky;
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L));
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.dist) best = { i, t, dist: d, point: lerp(a, b, t) };
  }
  let vertex = 0, vdist = Infinity;
  coords.forEach((c, k) => { const d = dist(c, P); if (d < vdist) { vdist = d; vertex = k; } });
  return { ...best, vertex, vdist };
}
