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

// uma reconstrução OpenSfM -> { origin:[lng,lat], positions(Float32Array xyz em metros), colors(Uint8Array rgb), count }
function toCloud(rec) {
  const ref = rec.reference_lla;
  const pts = Object.values(rec.points || {});
  if (!ref || !pts.length) return null;
  const zs = pts.map((p) => p.coordinates[2]).sort((a, b) => a - b);
  // chão estimado = 5% mais baixos; descarta ruído muito abaixo do chão ou muito alto (céu)
  const ground = percentile(zs, 0.05);
  const positions = new Float32Array(pts.length * 3);
  const colors = new Uint8Array(pts.length * 3);
  let n = 0;
  for (const p of pts) {
    const [x, y, z] = p.coordinates;
    const h = z - ground;
    if (h < -1.5 || h > 60) continue;
    positions[n * 3] = x; positions[n * 3 + 1] = y; positions[n * 3 + 2] = Math.max(0, h);
    const c = p.color || [200, 200, 200];
    // o formato traz cores 0–255 (alguns exportadores usam 0–1)
    const k = c[0] <= 1 && c[1] <= 1 && c[2] <= 1 ? 255 : 1;
    colors[n * 3] = c[0] * k; colors[n * 3 + 1] = c[1] * k; colors[n * 3 + 2] = c[2] * k;
    n++;
  }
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

export function cloudLayers(deck, clouds, { pointSize = 3, zOffset = 0, beforeId } = {}) {
  return clouds.map((c, i) => new deck.PointCloudLayer({
    id: `photo3d-${i}`,
    beforeId,
    coordinateSystem: deck.COORDINATE_SYSTEM.METER_OFFSETS,
    coordinateOrigin: [c.origin[0], c.origin[1], zOffset],
    data: { length: c.count, attributes: { getPosition: { value: c.positions, size: 3 }, getColor: { value: c.colors, size: 3 } } },
    pointSize,
    sizeUnits: 'pixels',
    material: false,
  }));
}
