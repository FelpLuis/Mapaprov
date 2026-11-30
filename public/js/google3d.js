// Modo opcional (pago): Google Photorealistic 3D Tiles desenhado dentro do MapLibre via deck.gl
import { ensureDeck, setDeckLayer, tileLoadOptions, onDeckError } from './deckhost.js';

const ROOT = 'https://tile.googleapis.com/v1/3dtiles/root.json';
let active = false;

export function googleActive() { return active; }

/**
 * @param map  mapa MapLibre
 * @param opts { key, beforeId, onCredits(text), onError(msg) }
 */
export async function enableGoogle3D(map, { key, beforeId, onCredits, onError }) {
  if (active) return;
  const deck = await ensureDeck(map);
  let lastCredits = '';
  let reported = false;
  const report = (msg) => { if (!reported) { reported = true; onError?.(msg); } };
  onDeckError(report);
  setDeckLayer('google', new deck.Tile3DLayer({
    id: 'google-3d',
    data: ROOT,
    beforeId,
    loadOptions: tileLoadOptions({ fetch: { headers: { 'X-GOOG-API-KEY': key } } }),
    onTilesetLoad: (tileset) => {
      tileset.options.onTraversalComplete = (selected) => {
        const credits = new Set();
        for (const t of selected) {
          const c = t.content?.gltf?.asset?.copyright;
          if (c) for (const part of c.split(';')) if (part.trim()) credits.add(part.trim());
        }
        const text = [...credits].join('; ');
        if (text !== lastCredits) { lastCredits = text; onCredits?.(text); }
        return selected;
      };
    },
    onTileError: (_tile, url, message) => report(String(message || url)),
  }));
  active = true;
}

export function disableGoogle3D() {
  if (!active) return;
  setDeckLayer('google', null);
  active = false;
}
