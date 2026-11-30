// Um único overlay deck.gl dentro do MapLibre, compartilhado por: Google 3D, modelos 3D próprios e nuvens de pontos das fotos
/* global deck, DracoDecoderModule */

const VENDOR = new URL('../vendor/', import.meta.url).href;
let overlay = null;
let loading = null;
const layers = new Map();
let errorHandler = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[data-src="${src}"]`)) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src;
    s.dataset.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`não foi possível carregar ${src}`));
    document.head.appendChild(s);
  });
}

// decodificador Draco servido pelo próprio site (modelos 3D compactados)
export const draco3d = {
  createDecoderModule: () => new Promise((resolve) => {
    DracoDecoderModule({ locateFile: (f) => `${VENDOR}draco/${f}`, onModuleLoaded: (m) => resolve(m) });
  }),
};
export const tileLoadOptions = (extra = {}) => ({ worker: false, modules: { draco3d }, ...extra });

export async function ensureDeck(map) {
  loading ||= (async () => {
    await loadScript(`${VENDOR}deck.gl.min.js`);
    await loadScript(`${VENDOR}draco/draco_wasm_wrapper.js`);
  })();
  await loading;
  if (!overlay) {
    overlay = new deck.MapboxOverlay({
      interleaved: true,
      layers: [],
      onError: (err) => { errorHandler?.(String(err?.message || err)); return true; },
    });
    map.addControl(overlay);
  }
  return deck;
}

export function onDeckError(fn) { errorHandler = fn; }

export function setDeckLayer(id, layer) {
  if (layer) layers.set(id, layer); else layers.delete(id);
  overlay?.setProps({ layers: [...layers.values()] });
}

export function hasDeckLayer(id) { return layers.has(id); }

// troca de uma vez todas as camadas cujo id começa com o prefixo
export function replaceDeckLayers(prefix, list) {
  for (const k of [...layers.keys()]) if (k.startsWith(prefix)) layers.delete(k);
  list.forEach((l, i) => layers.set(`${prefix}${i}`, l));
  overlay?.setProps({ layers: [...layers.values()] });
}
