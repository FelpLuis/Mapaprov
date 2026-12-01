// 3D a partir das fotos de rua: une as reconstruções (fotogrametria / SfM) que o Mapillary calcula
// para cada conjunto de fotos e devolve nuvens de pontos coloridas, em metros, prontas para o deck.gl.
import { SOURCES } from './config.js';

const cache = new Map(); // id do cluster -> nuvem pronta (ou promessa)

async function inflate(buf) {
  // os arquivos de reconstrução vêm compactados com zlib ("deflate")
  try {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate'));
    return await new Response(stream).text();
  } catch {
    return new TextDecoder().decode(buf);
  }
}

function percentile(sorted, p) { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0; }

// centro da câmera de cada foto (OpenSfM: rotação em eixo-ângulo e translação; C = -Rᵀ·t)
function cameraCenters(shots) {
  const out = [];
  for (const sh of Object.values(shots || {})) {
    const r = sh.rotation, t = sh.translation;
    if (!r || !t) continue;
    const th = Math.hypot(r[0], r[1], r[2]);
    let R;
    if (th < 1e-9) R = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    else {
      const [x, y, z] = [r[0] / th, r[1] / th, r[2] / th], c = Math.cos(th), s = Math.sin(th), C = 1 - c;
      R = [c + x * x * C, x * y * C - z * s, x * z * C + y * s,
        y * x * C + z * s, c + y * y * C, y * z * C - x * s,
        z * x * C - y * s, z * y * C + x * s, c + z * z * C];
    }
    // Rᵀ·t
    out.push([-(R[0] * t[0] + R[3] * t[1] + R[6] * t[2]), -(R[1] * t[0] + R[4] * t[1] + R[7] * t[2]), -(R[2] * t[0] + R[5] * t[1] + R[8] * t[2])]);
  }
  return out;
}

// uma reconstrução OpenSfM -> { origin:[lng,lat], positions(Float32Array xyz em metros), colors(Uint8Array rgb), count }
// limpeza: só pontos perto das câmeras, entre o chão e 30 m, e com vizinhos (remove pontos soltos/ruído)
function toCloud(rec) {
  const ref = rec.reference_lla;
  const pts = Object.values(rec.points || {});
  if (!ref || !pts.length) return null;
  const cams = cameraCenters(rec.shots);
  let ground;
  if (cams.length) {
    const cz = cams.map((c) => c[2]).sort((a, b) => a - b);
    ground = percentile(cz, 0.5) - 2.0; // câmera a ~2 m do chão (carro/pedestre)
  } else {
    ground = percentile(pts.map((p) => p.coordinates[2]).sort((a, b) => a - b), 0.05);
  }
  // grade das câmeras (10 m) para descartar pontos longe das fotos (pouco precisos)
  const camGrid = new Set(cams.map((c) => `${Math.floor(c[0] / 10)}:${Math.floor(c[1] / 10)}`));
  const nearCam = (x, y) => {
    if (!cams.length) return true;
    const gx = Math.floor(x / 10), gy = Math.floor(y / 10);
    for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) if (camGrid.has(`${gx + dx}:${gy + dy}`)) return true;
    return false;
  };
  const kept = [];
  for (const p of pts) {
    const [x, y, z] = p.coordinates;
    const hgt = z - ground;
    if (hgt < -0.6 || hgt > 30 || !nearCam(x, y)) continue;
    kept.push([x, y, hgt, p.color || [200, 200, 200]]);
  }
  // densidade: cada ponto precisa de pelo menos 3 vizinhos num cubo de ~1,2 m
  const V = 0.6, cell = new Map();
  const key = (x, y, z) => `${Math.floor(x / V)}:${Math.floor(y / V)}:${Math.floor(z / V)}`;
  for (const q of kept) { const k = key(q[0], q[1], q[2]); cell.set(k, (cell.get(k) || 0) + 1); }
  const positions = new Float32Array(kept.length * 3);
  const colors = new Uint8Array(kept.length * 3);
  let n = 0;
  for (const q of kept) {
    const ix = Math.floor(q[0] / V), iy = Math.floor(q[1] / V), iz = Math.floor(q[2] / V);
    let nb = -1;
    for (let dx = -1; dx <= 1 && nb < 3; dx++) for (let dy = -1; dy <= 1 && nb < 3; dy++) for (let dz = -1; dz <= 1 && nb < 3; dz++) nb += cell.get(`${ix + dx}:${iy + dy}:${iz + dz}`) || 0;
    if (nb < 3) continue;
    positions[n * 3] = q[0]; positions[n * 3 + 1] = q[1]; positions[n * 3 + 2] = Math.max(0, q[2]);
    const c = q[3];
    const k = c[0] <= 1 && c[1] <= 1 && c[2] <= 1 ? 255 : 1;
    colors[n * 3] = c[0] * k; colors[n * 3 + 1] = c[1] * k; colors[n * 3 + 2] = c[2] * k;
    n++;
  }
  if (!n) return null;
  return { origin: [ref.longitude, ref.latitude], positions: positions.subarray(0, n * 3), colors: colors.subarray(0, n * 3), count: n };
}

async function loadCluster(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const json = JSON.parse(await inflate(await r.arrayBuffer()));
  const recs = Array.isArray(json) ? json : [json];
  return recs.map(toCloud).filter(Boolean);
}

// divide a área em quadrados pequenos (a API limita o tamanho da busca)
function cells([w, s, e, n], step = 0.004) {
  const out = [];
  for (let x = w; x < e; x += step) for (let y = s; y < n; y += step) out.push([x, y, Math.min(x + step, e), Math.min(y + step, n)]);
  return out;
}

/**
 * Busca e une as reconstruções 3D das fotos da área.
 * @returns {Promise<{clouds: object[], points: number, photos: number}>}
 */
export async function loadPhotoClouds(token, bounds, { onProgress, maxClusters = 60 } = {}) {
  const clusters = new Map();
  let photos = 0;
  for (const c of cells(bounds)) {
    const url = `${SOURCES.mapillaryImages}?access_token=${encodeURIComponent(token)}&fields=id,sfm_cluster&bbox=${c.map((v) => v.toFixed(6)).join(',')}&limit=2000`;
    const r = await fetch(url);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
    for (const im of j.data || []) {
      photos++;
      const sc = im.sfm_cluster;
      if (sc?.id && sc.url && !clusters.has(sc.id)) clusters.set(sc.id, sc.url);
    }
    onProgress?.({ stage: 'fotos', photos, clusters: clusters.size });
    if (clusters.size >= maxClusters) break;
  }
  const list = [...clusters].slice(0, maxClusters);
  const clouds = [];
  let done = 0;
  // baixa 4 reconstruções por vez
  const queue = [...list];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const [id, url] = queue.shift();
      try {
        if (!cache.has(id)) cache.set(id, loadCluster(url));
        clouds.push(...(await cache.get(id)));
      } catch {
        cache.delete(id);
      }
      done++;
      onProgress?.({ stage: 'reconstrução', done, total: list.length });
    }
  }));
  return { clouds, points: clouds.reduce((t, c) => t + c.count, 0), photos };
}

// pontos com tamanho em METROS: de perto formam superfícies; de longe somem em vez de virar "poeira" de pixels.
// elevation(lng, lat) devolve a altura do terreno (quando o relevo 3D está ligado) para os pontos não ficarem enterrados.
export function cloudLayers(deck, clouds, { pointSize = 0.35, elevation, beforeId } = {}) {
  return clouds.map((c, i) => new deck.PointCloudLayer({
    id: `photo3d-${i}`,
    beforeId,
    coordinateSystem: deck.COORDINATE_SYSTEM.METER_OFFSETS,
    coordinateOrigin: [c.origin[0], c.origin[1], elevation ? elevation(c.origin[0], c.origin[1]) : 0],
    data: { length: c.count, attributes: { getPosition: { value: c.positions, size: 3 }, getColor: { value: c.colors, size: 3 } } },
    pointSize,
    sizeUnits: 'meters',
    material: false,
  }));
}
