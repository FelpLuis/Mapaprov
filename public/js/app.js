// Fiber 3D — projetista de redes FTTH em mapa 3D (Cubatão/SP)
import { CITY, SOURCES, KINDS, KIND_ORDER, CABLE_TYPES, FIBER_COUNTS, SPLITTERS, defaultProps, defaultCableProps, LOSS } from './config.js';
import { dist, fmtM, lineLength, bboxOf } from './geo.js';
import { store, uid, emptyProject, removeDuplicates } from './store.js';
import { buildPoints, buildCableLines, build3D, buildHandles, buildRefs, ctoUsage, elColor, cablePaths3D, cableColor } from './render.js';
import { readKmlFile, readKmlArchive, resolveIconColors, inferColorsFromCables, parseKml, snapCables, toKml, toKmz, toGeoJSON } from './kml.js';
import { cableLength, powerBudget, materials, materialsCsv, buildGraph } from './analysis.js';
import { openSplice } from './splice.js';
import { openPop } from './pop.js';
import { nearestOnLine, fmtUTM, parseCoordinate, polygonArea, fmtArea, locateOnCable, viability, csvToFeatures, featureName, readShapefile } from './tools.js';
import { BUILTIN, MINI3D, DEFAULT_KIND_ICON, iconIdFor, parseKey, syncIconCanvas, iconCanvas, iconPreview, toImageData, badgeCanvas, isAsyncIcon, readIconFile, anchorOf } from './icons.js';
import { h, clear, toast, modal, download, pickFile, field, select, icon } from './ui.js';
import { enableGoogle3D, disableGoogle3D, googleActive } from './google3d.js';
import { showStreetPhoto, closeStreetPhoto, resizeStreetPhoto, toggleSpatial } from './streetphotos.js';
import { ensureDeck, replaceDeckLayers, tileLoadOptions } from './deckhost.js';
import { loadPhotoClouds, cloudLayers } from './photo3d.js';

/* global maplibregl */
maplibregl.setWorkerUrl(new URL('../vendor/maplibre-gl-csp-worker.js', import.meta.url).href);

const PREFS_KEY = 'fiber3d.prefs.v2';
const readPrefs = (k) => { try { return JSON.parse(localStorage.getItem(k)) || null; } catch { return null; } };
// migração da v1: mantém chaves, filtros e posição, mas volta aos padrões leves de renderização
const oldPrefs = readPrefs('fiber3d.prefs.v1');
const migrated = oldPrefs ? { ...oldPrefs, terrain: false, exaggeration: 1, satellite: false, baseMode: 'map' } : null;
const firstRun = !readPrefs(PREFS_KEY) && !oldPrefs;
const prefs = Object.assign({
  baseMode: 'map', drawerOpen: false, drawerTab: 'layers',
  satellite: false, terrain: false, exaggeration: 1, buildings: true, boundary: true, labels: true, scale3d: 3,
  photo3dSize: 0.35, photo3dVisible: true, models: [], google3d: false, googleZ: 0, googleKey: '', mapillaryToken: '', mlyCoverage: true,
  hiddenKinds: [], hiddenCables: [], autoPoles: true, cableTipo: 'distribuicao', cableFibras: 12, cableLanc: 'aereo', view: null,
}, readPrefs(PREFS_KEY) || migrated || {});
if (prefs.photo3dSize > 2) prefs.photo3dSize = 0.35; // antes era em pixels
const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ } };

// chaves compartilhadas pela equipe: arquivo opcional public/config.json no servidor (fora do git)
const siteConfig = await fetch('config.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
const googleKey = () => (prefs.googleKey || siteConfig.googleMapsKey || '').trim();
const mapillaryToken = () => (prefs.mapillaryToken || siteConfig.mapillaryToken || '').trim();

const state = {
  tool: 'select',          // select | add:<kind> | cable | drop | measure
  sel: null,               // { type: 'el'|'cable', id }
  draft: null,             // { coords: [], nodes: [] }
  measure: [],
  drag: null,
  overlayEdit: null,       // id da imagem de planta em ajuste
  tab: ['places', 'style', 'layers', 'analysis', 'bom', 'help', 'settings'].includes(prefs.drawerTab) ? prefs.drawerTab : 'places',
  hasGlyphs: false,
  basemapOk: false,
};

/* ---------------------------------------------------------------- mapa ---------------------------------------------------------------- */

async function loadStyle() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch(SOURCES.style, { signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) throw new Error(r.status);
    state.basemapOk = true;
    return await r.json();
  } catch {
    // sem acesso ao mapa base vetorial: usa fundo liso + satélite
    prefs.satellite = true;
    prefs.baseMode = prefs.baseMode === 'map' ? 'sat' : prefs.baseMode;
    return { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#d9dee5' } }] };
  }
}

await store.init();
// uma vez por projeto salvo: todas as CTOs passam a usar o ícone padrão (caixa de atendimento 3D)
if (!store.project.ctoIconsPadrao) {
  resetKindIcon(store.project, 'cto');
  store.project.ctoIconsPadrao = 1;
  store.save();
}
const style = await loadStyle();
state.hasGlyphs = !!style.glyphs;
const v = prefs.view || {};
const map = new maplibregl.Map({
  container: 'map',
  style,
  center: v.center || CITY.center,
  zoom: v.zoom ?? (firstRun ? 10.5 : CITY.zoom),
  pitch: v.pitch ?? (firstRun ? 0 : 50),
  bearing: v.bearing ?? CITY.bearing,
  maxPitch: 80,
  hash: false,
  attributionControl: { compact: true },
  // desempenho: limita a resolução em telas de alta densidade e só suaviza bordas em telas comuns
  pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
  canvasContextAttributes: { antialias: true, powerPreference: 'high-performance' },
  fadeDuration: 120,
  refreshExpiredTiles: false,
});
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
window.fiberMap = map; // útil para depuração no console

const EMPTY = { type: 'FeatureCollection', features: [] };
let baseLayerIds = [];

function firstLayer(pred) { return map.getStyle().layers.find(pred)?.id; }

map.on('load', () => {
  baseLayerIds = map.getStyle().layers.map((l) => l.id);
  // satélite (Esri World Imagery) abaixo das ruas e rótulos
  map.addSource('sat', { type: 'raster', tiles: [SOURCES.satellite], tileSize: 256, maxzoom: 19, attribution: 'Imagens © Esri, Maxar, Earthstar Geographics' });
  const beforeSat = firstLayer((l) => l['source-layer'] === 'transportation' || l.type === 'symbol' || l.type === 'fill-extrusion');
  map.addLayer({ id: 'sat', type: 'raster', source: 'sat', layout: { visibility: prefs.satellite ? 'visible' : 'none' } }, beforeSat);

  // relevo (Serra do Mar)
  map.addSource('dem', { type: 'raster-dem', tiles: [SOURCES.terrain], tileSize: 256, encoding: 'terrarium', maxzoom: 15, attribution: 'Relevo: Mapzen/AWS Terrain Tiles' });
  map.addSource('dem-hs', { type: 'raster-dem', tiles: [SOURCES.terrain], tileSize: 256, encoding: 'terrarium', maxzoom: 15 });
  map.addLayer({ id: 'hillshade', type: 'hillshade', source: 'dem-hs', paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#334155' }, layout: { visibility: prefs.terrain ? 'visible' : 'none' } }, beforeSat);
  applyTerrain();
  try { map.setSky({ 'sky-color': '#2a1d8f', 'horizon-color': '#8fdcff', 'fog-color': '#c9d6f0', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.9 }); } catch { /* opcional */ }

  // limite municipal (IBGE)
  map.addSource('boundary', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'boundary-line', type: 'line', source: 'boundary', paint: { 'line-color': '#9b00ff', 'line-width': 2.5, 'line-dasharray': [3, 2] }, layout: { visibility: prefs.boundary ? 'visible' : 'none' } });
  fetch(SOURCES.ibge(CITY.ibge)).then((r) => r.json()).then((g) => map.getSource('boundary').setData(g)).catch(() => {});

  // planta / referências
  map.addSource('refs', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'refs-fill', type: 'fill', source: 'refs', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': ['get', '_color'], 'fill-opacity': 0.15 } });
  map.addLayer({ id: 'refs-line', type: 'line', source: 'refs', paint: { 'line-color': ['get', '_color'], 'line-width': 1.5 } });
  map.addLayer({ id: 'refs-pt', type: 'circle', source: 'refs', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': ['get', '_color'], 'circle-radius': 4 } });

  // rede
  map.addSource('cables', { type: 'geojson', data: EMPTY });
  map.addSource('net3d', { type: 'geojson', data: EMPTY });
  map.addSource('points', { type: 'geojson', data: EMPTY });
  map.addSource('draft', { type: 'geojson', data: EMPTY });
  map.addSource('handles', { type: 'geojson', data: EMPTY });

  map.addLayer({ id: 'cable-casing', type: 'line', source: 'cables', layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['case', ['==', ['get', 'sel'], 1], '#00ceff', '#140058'], 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 2, 18, 7], 'line-opacity': 0.55 } });
  map.addLayer({ id: 'cable-line', type: 'line', source: 'cables', filter: ['!=', ['get', 'lanc'], 'subterraneo'], layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 18, ['case', ['==', ['get', 'tipo'], 'backbone'], 4.5, ['==', ['get', 'tipo'], 'drop'], 1.8, 3.2]] } });
  map.addLayer({ id: 'cable-ug', type: 'line', source: 'cables', filter: ['==', ['get', 'lanc'], 'subterraneo'],
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 18, 3.5], 'line-dasharray': [2, 1.5] } });
  // objetos 3D só de perto (de longe bastam linhas e pontos: bem mais leve)
  map.addLayer({ id: 'net3d', type: 'fill-extrusion', source: 'net3d', minzoom: 15.5,
    paint: { 'fill-extrusion-color': ['get', 'color'], 'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-height': ['get', 'top'], 'fill-extrusion-opacity': 0.96 } });
  // postes = pontos discretos; demais elementos = pino com a sigla (base do pino no ponto exato)
  map.addLayer({ id: 'points', type: 'circle', source: 'points',
    paint: {
      'circle-color': ['case', ['==', ['get', 'kind'], 'poste'], '#cbd5e1', ['get', 'color']],
      // de longe: pontos coloridos limpos (os pinos só aparecem a partir do zoom 15)
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, ['match', ['get', 'kind'], 'poste', 1.2, 'cliente', 2, 3.2], 15, ['match', ['get', 'kind'], 'poste', 2.2, 'cliente', 3, 4.5], 18, ['match', ['get', 'kind'], 'poste', 4.5, 3]],
      'circle-stroke-color': ['case', ['==', ['get', 'sel'], 1], '#00ceff', ['==', ['get', 'kind'], 'poste'], '#140058', '#ffffff'],
      'circle-stroke-width': ['case', ['==', ['get', 'sel'], 1], 3, ['==', ['get', 'kind'], 'poste'], 1, 1.4],
      // de perto (onde aparecem os ícones) some a bolinha embaixo deles; postes continuam como ponto
      'circle-opacity': ['step', ['zoom'], 1, 15, ['case', ['==', ['get', 'kind'], 'poste'], 1, 0]],
      'circle-stroke-opacity': ['step', ['zoom'], 1, 15, ['case', ['==', ['get', 'kind'], 'poste'], 1, 0]],
      'circle-pitch-alignment': 'map',
    } });
  map.addLayer({ id: 'markers', type: 'symbol', source: 'points', minzoom: 15, filter: ['!=', ['get', 'kind'], 'poste'],
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-anchor': ['get', 'anchor'],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 15, ['match', ['get', 'kind'], 'cliente', 0.5, 'marcador', 0.55, 0.65], 17, ['match', ['get', 'kind'], 'cliente', 0.7, 'marcador', 0.7, 0.9], 19, ['match', ['get', 'kind'], 'cliente', 0.85, 'marcador', 0.8, 1.1]],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'symbol-sort-key': ['case', ['==', ['get', 'sel'], 1], 2, ['==', ['get', 'kind'], 'cliente'], 0, 1],
      'symbol-z-order': 'source',
      'icon-pitch-alignment': 'viewport',
      'icon-rotation-alignment': 'viewport',
    } });
  if (state.hasGlyphs) {
    map.addLayer({ id: 'point-labels', type: 'symbol', source: 'points', minzoom: 16, filter: ['!=', ['get', 'kind'], 'poste'],
      layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-offset': ['case', ['==', ['get', 'anchor'], 'center'], ['literal', [0, 1.3]], ['literal', [0, 0.7]]], 'text-anchor': 'top', 'text-optional': true, 'text-padding': 4 },
      paint: { 'text-color': '#ffffff', 'text-halo-color': '#140058', 'text-halo-width': 2 } });
    map.addLayer({ id: 'cable-labels', type: 'symbol', source: 'cables', minzoom: 17,
      layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11 },
      paint: { 'text-color': '#fde68a', 'text-halo-color': '#140058', 'text-halo-width': 1.4 } });
  }
  map.addLayer({ id: 'draft-fill', type: 'fill', source: 'draft', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#00ceff', 'fill-opacity': 0.15 } });
  map.addSource('ana', { type: 'geojson', data: EMPTY });
  map.addSource('ana-otdr', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'ana-line', type: 'line', source: 'ana', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': ['get', 'cor'], 'line-width': 2.5, 'line-dasharray': [2, 1.5] } });
  map.addLayer({ id: 'ana-pt', type: 'circle', source: 'ana', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': '#00ceff', 'circle-radius': 8, 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
  map.addLayer({ id: 'otdr-pt', type: 'circle', source: 'ana-otdr', paint: { 'circle-color': ['match', ['get', 'kind'], 'rompimento', '#ff3b30', '#fbbc04'], 'circle-radius': ['match', ['get', 'kind'], 'rompimento', 11, 6], 'circle-stroke-color': '#fff', 'circle-stroke-width': 3, 'circle-pitch-alignment': 'map' } });
  map.addLayer({ id: 'draft-line', type: 'line', source: 'draft', paint: { 'line-color': '#00ceff', 'line-width': 3, 'line-dasharray': [1.5, 1] } });
  map.addLayer({ id: 'draft-pt', type: 'circle', source: 'draft', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': '#00ceff', 'circle-radius': 4, 'circle-stroke-color': '#140058', 'circle-stroke-width': 1 } });
  if (mapillaryToken()) addMapillaryCoverage();
  map.addSource('sv', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'sv-fov', type: 'fill', source: 'sv', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#fbbc04', 'fill-opacity': 0.35 } });
  map.addLayer({ id: 'sv-fov-line', type: 'line', source: 'sv', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'line-color': '#fbbc04', 'line-width': 1.5 } });
  map.addLayer({ id: 'sv', type: 'circle', source: 'sv', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': '#fbbc04', 'circle-radius': 9, 'circle-stroke-color': '#140058', 'circle-stroke-width': 3, 'circle-pitch-alignment': 'map' } });
  map.addLayer({ id: 'handles', type: 'circle', source: 'handles', paint: { 'circle-color': '#fff', 'circle-radius': 6, 'circle-stroke-color': '#9b00ff', 'circle-stroke-width': 2.5, 'circle-pitch-alignment': 'map' } });

  applyBuildings();
  applyLabels();
  for (const o of store.project.overlays) addOverlayLayer(o);
  refreshMap();
  renderTab();
  updateStatus();
  if (!state.basemapOk) toast('Mapa base vetorial indisponível — usando imagem de satélite.', 'warn', 6000);
  if (prefs.google3d) applyGoogleMode();
  ensureDeck(map).then(() => {
    state.deckReady = true;
    // a linha no chão dos cabos aéreos vira sombra de perto (o cabo de verdade está no alto, em 3D)
    const fade = (full, faint) => ['interpolate', ['linear'], ['zoom'], CABLE3D_ZOOM - 0.3, full, CABLE3D_ZOOM, faint];
    map.setPaintProperty('cable-line', 'line-opacity', fade(1, 0.28));
    map.setPaintProperty('cable-casing', 'line-opacity', fade(0.55, 0.12));
    refreshMap();
  }).catch(() => { /* sem deck.gl: fica só a linha no chão */ });
  if ((store.project.extLayers || []).length) drawExtLayers();
  if (allModels().length) drawModels().catch((err) => toast(`Modelos 3D: ${err.message}`, 'error'));
  hideLoading();
  // primeira visita: chega voando até Cubatão, como no Google Earth
  if (firstRun) setTimeout(() => map.flyTo({ center: CITY.center, zoom: 16.5, pitch: 58, bearing: -20, duration: 5000, essential: true }), 500);
});

function hideLoading() {
  const l = document.getElementById('loading');
  if (!l || l.classList.contains('done')) return;
  l.classList.add('done');
  setTimeout(() => l.remove(), 400);
}
setTimeout(hideLoading, 12000); // nunca prende a tela se algum recurso externo demorar

/* ------------------------------------------------------- modo realista (Google) ------------------------------------------------------- */

const credits = document.getElementById('g-credits');

async function applyGoogleMode() {
  const on = prefs.google3d && !!googleKey();
  if (on && !googleActive()) {
    // o conteúdo do Google não é misturado com outros mapas base: esconde OSM/satélite/relevo
    for (const id of baseLayerIds) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
    map.setLayoutProperty('sat', 'visibility', 'none');
    map.setLayoutProperty('hillshade', 'visibility', 'none');
    map.setTerrain(null);
    credits.hidden = false;
    clear(credits, h('b', null, 'Google'), h('span', null, ''));
    try {
      await enableGoogle3D(map, {
        key: googleKey(),
        beforeId: 'cable-casing',
        onCredits: (t) => { credits.lastChild.textContent = t ? ` · ${t}` : ''; },
        onError: (msg) => toast(`Google 3D: ${msg}. Confira a chave e se a "Map Tiles API" está ativada no Google Cloud.`, 'error', 10000),
      });
      if (map.getPitch() < 40) map.easeTo({ pitch: 60 });
    } catch (err) {
      toast(`Não foi possível ativar o modo realista: ${err.message}`, 'error', 8000);
      prefs.google3d = false; savePrefs(); applyGoogleMode();
    }
  } else if (!on && googleActive()) {
    disableGoogle3D(map);
    credits.hidden = true;
    for (const id of baseLayerIds) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible');
    if (!state.basemapOk && map.getLayer('bg')) map.setLayoutProperty('bg', 'visibility', 'visible');
    map.setLayoutProperty('sat', 'visibility', prefs.satellite ? 'visible' : 'none');
    applyBuildings();
    applyLabels();
    applyTerrain();
  }
  refreshMap();
}

/* ------------------------------------------------------------- marcadores ------------------------------------------------------------- */
// imagens dos ícones são desenhadas quando o mapa pede (uma por ícone + cor da PON + selecionado)
const ixcHost = () => siteConfig.ixcHost || 'ixc.updown.com.br';
const loadingIcons = new Set();
const failedIcons = new Set();
map.on('styleimagemissing', (e) => {
  const k = parseKey(e.id);
  if (!k || map.hasImage(e.id)) return;
  if (!isAsyncIcon(k.id)) {
    const c = syncIconCanvas(k.id, k.color, k.sel);
    if (c) map.addImage(e.id, toImageData(c), { pixelRatio: 2 });
    return;
  }
  if (loadingIcons.has(e.id)) return;
  loadingIcons.add(e.id);
  iconCanvas(store.project, k.id, null, k.color, k.sel, ixcHost())
    .then((c) => toImageData(c))
    .catch(() => {
      if (!failedIcons.has(k.id)) { failedIcons.add(k.id); toast(`Não foi possível carregar o ícone ${k.id.slice(2, 80)}. Use "Enviar imagem" no seletor de ícones.`, 'warn', 8000); }
      return toImageData(badgeCanvas('alerta', k.color, k.sel));
    })
    .then((img) => { if (!map.hasImage(e.id)) map.addImage(e.id, img, { pixelRatio: 2 }); refreshMap(); });
});

/* --------------------------------------------------------- fotos de rua ----------------------------------------------------------- */
// Ordem: Google Street View embutido (se houver chave) → Mapillary embutido (gratuito) → Street View do Google numa janela ao lado (gratuito)

const sv = document.getElementById('sv');
const svFrame = document.getElementById('sv-frame');
const svMly = document.getElementById('sv-mly');
const svTitle = document.getElementById('sv-title');
const svGoogleBtn = document.getElementById('sv-google');
let svLast = null;

const svLayoutBtn = document.getElementById('sv-layout');
function setSvVisible(on) {
  const wasOpen = !sv.hidden;
  sv.hidden = !on;
  document.body.classList.toggle('sv-open', on);
  document.body.classList.toggle('sv-split', on && (prefs.svLayout || 'split') === 'split');
  clear(svLayoutBtn, icon((prefs.svLayout || 'split') === 'split' ? 'popout' : 'split', 17));
  svLayoutBtn.dataset.tip = (prefs.svLayout || 'split') === 'split' ? 'Janela flutuante' : 'Dividir a tela';
  if (on !== wasOpen || on) requestAnimationFrame(() => { map.resize(); resizeStreetPhoto(); });
  syncCoverage();
}
function closeStreetView() {
  setSvVisible(false);
  svSpatialBtn.classList.remove('active');
  svFrame.src = 'about:blank';
  closeStreetPhoto();
  map.getSource('sv')?.setData(EMPTY);
}
document.getElementById('sv-close').onclick = closeStreetView;
const svSpatialBtn = document.getElementById('sv-3d');
svSpatialBtn.onclick = () => { const on = toggleSpatial(); svSpatialBtn.classList.toggle('active', on); };
document.getElementById('sv-build').onclick = () => {
  if (!svLast) return;
  const [lng, lat] = svLast, d = 0.0035;
  buildPhoto3D([lng - d, lat - d, lng + d, lat + d]);
  toast('Montando o 3D das fotos em volta deste ponto…');
};
svLayoutBtn.onclick = () => { prefs.svLayout = (prefs.svLayout || 'split') === 'split' ? 'float' : 'split'; savePrefs(); setSvVisible(true); };
svGoogleBtn.onclick = () => { if (svLast) googlePopup(svLast); };
new ResizeObserver(() => resizeStreetPhoto()).observe(sv);

const gsvUrl = ([lng, lat], heading) => `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lng}${heading != null ? `&heading=${Math.round(heading)}` : ''}`;

// janela do Google Street View reaproveitada a cada clique (site normal do Google: sem chave e sem custo)
function googlePopup(lngLat, heading = (map.getBearing() + 360) % 360) {
  const w = window.open(gsvUrl(lngLat, heading), 'fiber3d-streetview', 'popup,width=960,height=640');
  if (!w) toast('O navegador bloqueou a janela do Street View. Permita pop-ups para este site.', 'warn', 7000);
}

// ponto da câmera + cone mostrando para onde a foto está olhando
function svMarker(lngLat, bearing, follow = false) {
  const f = [];
  if (bearing != null) {
    const R = 28, fov = 70, pts = [lngLat];
    for (let a = -fov / 2; a <= fov / 2; a += 7) {
      const r = ((bearing + a) * Math.PI) / 180;
      pts.push([lngLat[0] + (Math.sin(r) * R) / (111320 * Math.cos((lngLat[1] * Math.PI) / 180)), lngLat[1] + (Math.cos(r) * R) / 110540]);
    }
    pts.push(lngLat);
    f.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [pts] }, properties: {} });
  }
  f.push({ type: 'Feature', geometry: { type: 'Point', coordinates: lngLat }, properties: {} });
  map.getSource('sv')?.setData({ type: 'FeatureCollection', features: f });
  if (follow) {
    // mantém a câmera dentro da área central do mapa (como o "bonequinho" do Google)
    const p = map.project(lngLat), c = map.getCanvas();
    const W = c.clientWidth, H = c.clientHeight;
    if (p.x < W * 0.2 || p.x > W * 0.8 || p.y < H * 0.2 || p.y > H * 0.8) map.easeTo({ center: lngLat, duration: 500 });
  }
}

async function openStreetView(lngLat, label) {
  svLast = lngLat;
  const [lng, lat] = lngLat;
  svTitle.textContent = label || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  if (googleKey()) {
    svMly.hidden = true; svFrame.hidden = false;
    svFrame.src = SOURCES.streetView(googleKey(), lat, lng, (map.getBearing() + 360) % 360);
    setSvVisible(true);
    svMarker(lngLat, (map.getBearing() + 360) % 360, true);
    return;
  }
  if (mapillaryToken()) {
    svFrame.hidden = true; svMly.hidden = false;
    setSvVisible(true);
    svTitle.textContent = 'Buscando a foto mais próxima…';
    svMarker(lngLat, null, true);
    try {
      const img = await showStreetPhoto(svMly, mapillaryToken(), lngLat, ({ lngLat: pos, bearing, capturedAt }) => {
        svMarker(pos, bearing, true);
        svLast = pos;
        svTitle.textContent = `${label ? `${label} · ` : ''}${capturedAt ? `foto de ${new Date(capturedAt).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' })}` : 'foto'} · Mapillary`;
      });
      if (!img) {
        closeStreetView();
        toast('O Mapillary não tem fotos perto deste ponto — abrindo o Street View do Google numa janela.', 'warn', 6000);
        googlePopup(lngLat);
      }
    } catch (err) {
      svTitle.textContent = 'Falha no Mapillary';
      toast(`Mapillary: ${err.message}`, 'error', 7000);
    }
    return;
  }
  googlePopup(lngLat);
  svMarker(lngLat);
}

// linhas verdes = ruas com fotos gratuitas do Mapillary
function addMapillaryCoverage() {
  if (map.getSource('mly')) return;
  map.addSource('mly', { type: 'vector', tiles: [SOURCES.mapillaryTiles(mapillaryToken())], minzoom: 6, maxzoom: 14, attribution: 'Fotos de rua © Mapillary' });
  const vis = prefs.mlyCoverage ? 'visible' : 'none';
  map.addLayer({ id: 'mly-seq', type: 'line', source: 'mly', 'source-layer': 'sequence', layout: { visibility: vis, 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#05cb63', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.5, 18, 5], 'line-opacity': 0.55, 'line-blur': 0.5 } }, 'cable-casing');
  syncCoverage();
}

// as ruas com foto só aparecem enquanto a ferramenta de foto/Street View está em uso (mapa limpo no resto do tempo)
function syncCoverage() {
  const on = prefs.mlyCoverage && (state.tool === 'streetview' || !sv.hidden || state.pegDrag);
  if (map.getLayer('mly-seq')) map.setLayoutProperty('mly-seq', 'visibility', on ? 'visible' : 'none');
}

function setMlyCoverage(on) {
  prefs.mlyCoverage = on; savePrefs();
  if (on && mapillaryToken()) addMapillaryCoverage();
  syncCoverage();
}

/* ---------------------------------------------------- 3D montado a partir das fotos ---------------------------------------------------- */
const photo3d = { clouds: [], points: 0, photos: 0, busy: false, status: '' };

function drawPhoto3D() {
  if (!photo3d.clouds.length || !prefs.photo3dVisible) { replaceDeckLayers('photo3d-', []); return; }
  ensureDeck(map).then((deck) => {
    replaceDeckLayers('photo3d-', cloudLayers(deck, photo3d.clouds, { pointSize: Number(prefs.photo3dSize) || 0.35, elevation: terrainElev(), beforeId: 'cable-casing' }));
  });
}

async function buildPhoto3D(bounds) {
  const tok = mapillaryToken();
  if (!tok) { toast('Cadastre o token gratuito do Mapillary em Camadas → Chaves de API.', 'warn'); return; }
  if (photo3d.busy) return;
  if (!bounds) {
    if (map.getZoom() < 15.5) { toast('Aproxime o mapa (zoom 15,5 ou mais) para montar o 3D de uma área.', 'warn'); return; }
    const b = map.getBounds();
    bounds = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
  }
  photo3d.busy = true;
  const setStatus = (t) => { photo3d.status = t; const el = document.getElementById('photo3d-status'); if (el) el.textContent = t; };
  setStatus('Procurando fotos…');
  try {
    const r = await loadPhotoClouds(tok, bounds, {
      onProgress: (p) => setStatus(p.stage === 'fotos' ? `${p.photos} fotos encontradas…` : `Unindo reconstruções ${p.done}/${p.total}…`),
    });
    photo3d.clouds = r.clouds; photo3d.points = r.points; photo3d.photos = r.photos;
    prefs.photo3dVisible = true; savePrefs();
    drawPhoto3D();
    setStatus(r.points ? `${r.points.toLocaleString('pt-BR')} pontos 3D de ${r.photos.toLocaleString('pt-BR')} fotos` : 'Nenhuma reconstrução 3D disponível nesta área.');
    if (r.points && map.getPitch() < 45) map.easeTo({ pitch: 60, duration: 800 });
    if (!r.points) toast('O Mapillary ainda não tem reconstrução 3D nesta área. Fotografar as ruas com o app do Mapillary cria novas.', 'warn', 8000);
  } catch (err) {
    setStatus(`Falha: ${err.message}`);
    toast(`3D das fotos: ${err.message}`, 'error', 7000);
  } finally {
    photo3d.busy = false;
    renderTabSoon();
  }
}

function clearPhoto3D() {
  photo3d.clouds = []; photo3d.points = 0; photo3d.photos = 0; photo3d.status = '';
  drawPhoto3D();
  renderTabSoon();
}

// modelos 3D próprios (ex.: levantamento com drone processado no WebODM, exportado como 3D Tiles)
function allModels() { return [...(siteConfig.models || []).map((m) => ({ ...m, shared: true })), ...(prefs.models || [])]; }
async function drawModels() {
  const list = allModels();
  const visible = list.filter((m) => !(prefs.hiddenModels || []).includes(m.url));
  if (!visible.length) { replaceDeckLayers('model-', []); return; }
  const deck = await ensureDeck(map);
  replaceDeckLayers('model-', visible.map((m, i) => new deck.Tile3DLayer({
    id: `model-${i}-${m.url}`, data: new URL(m.url, location.href).href, beforeId: 'cable-casing', loadOptions: tileLoadOptions(),
    onTileError: (_t, url, msg) => toast(`Modelo 3D "${m.name}": ${msg || url}`, 'error', 7000),
  })));
}

/* ------------------------------------------------------------ modos de base ------------------------------------------------------------ */
// Mapa (ruas) · Satélite · Realista (satélite + prédios 3D + relevo, câmera inclinada) — todos gratuitos
function applyBaseMode(mode, { fly = true } = {}) {
  prefs.baseMode = mode;
  prefs.satellite = mode !== 'map';
  prefs.terrain = mode === 'real';
  if (mode === 'real') prefs.buildings = true;
  savePrefs();
  if (!googleActive()) {
    map.setLayoutProperty('sat', 'visibility', prefs.satellite ? 'visible' : 'none');
    applyBaseLayers();
    applyTerrain();
  }
  if (fly && mode === 'real') map.easeTo({ pitch: 65, zoom: Math.max(map.getZoom(), 17), duration: 900 });
  syncModeButtons();
  renderTabSoon();
}

function syncModeButtons() { renderTabSoon(); }

function applyTerrain() {
  if (prefs.terrain) map.setTerrain({ source: 'dem', exaggeration: Number(prefs.exaggeration) || 1 });
  else map.setTerrain(null);
  elevKey = '';
  setTimeout(() => { drawCables3D(); if (photo3d.clouds.length) drawPhoto3D(); }, 50);
  if (map.getLayer('hillshade')) map.setLayoutProperty('hillshade', 'visibility', prefs.terrain ? 'visible' : 'none');
}

const baseOpacity = new Map();
function applyBaseLayers() {
  if (googleActive()) return;
  const sat = prefs.baseMode !== 'map' || !state.basemapOk;
  for (const id of baseLayerIds) {
    const l = map.getLayer(id);
    if (!l) continue;
    let vis;
    if (l.type === 'symbol') vis = prefs.labels;
    else if (l.sourceLayer === 'building') vis = prefs.buildings && (l.type === 'fill-extrusion' || !sat);
    else vis = !sat;
    map.setLayoutProperty(id, 'visibility', vis ? 'visible' : 'none');
    if (l.type === 'fill-extrusion') {
      if (!baseOpacity.has(id)) baseOpacity.set(id, map.getPaintProperty(id, 'fill-extrusion-opacity') ?? 1);
      map.setPaintProperty(id, 'fill-extrusion-opacity', sat ? 0.45 : baseOpacity.get(id));
    }
  }
}
const applyBuildings = applyBaseLayers;
const applyLabels = applyBaseLayers;

function visibleProject() {
  const p = store.project;
  const hk = new Set(prefs.hiddenKinds), hc = new Set(prefs.hiddenCables);
  const hg = new Set(p.groups.filter((g) => g.visible === false).map((g) => g.id));
  return { ...p, elements: p.elements.filter((e) => !hk.has(e.kind) && !e.hidden && !hg.has(e.pid)), cables: p.cables.filter((c) => !hc.has(c.props.tipo) && !c.hidden && !hg.has(c.pid)) };
}

let refreshQueued = false;
let refreshLight = true;
let refsKey = '';
// light = só pontos/linhas (usado durante o arrasto); o 3D é refeito ao soltar
function refreshMap(light = false) {
  refreshLight = refreshLight && light;
  if (refreshQueued) return;
  refreshQueued = true;
  requestAnimationFrame(() => {
    refreshQueued = false;
    const onlyLight = refreshLight;
    refreshLight = true;
    if (!map.getSource('points')) return;
    const vp = visibleProject();
    map.getSource('points').setData(buildPoints(vp, state.sel));
    map.getSource('cables').setData(buildCableLines(vp, state.sel));
    if (!onlyLight) {
      drawCables3D(vp);
      map.getSource('net3d').setData(build3D(vp, state.sel, Number(prefs.scale3d) || 3, googleActive() ? Number(prefs.googleZ) || 0 : 0));
      const rk = store.project.refs.map((r) => `${r.id}:${r.visible}:${r.color}:${r.geojson.features.length}`).join('|');
      if (rk !== refsKey) { refsKey = rk; map.getSource('refs').setData(buildRefs(store.project)); }
    }
    refreshDraft();
    refreshHandles();
  });
}

// cabos aéreos em 3D (linhas suaves do deck.gl); a linha no chão vira só uma sombra quando o 3D aparece
const CABLE3D_ZOOM = 15.5;
const terrainElev = () => (prefs.terrain && !googleActive() ? (lng, lat) => map.queryTerrainElevation([lng, lat]) || 0 : null);
function drawCables3D(vp = visibleProject()) {
  if (!state.deckReady) return;
  const data = cablePaths3D(vp, state.sel, { elev: terrainElev(), zAdd: googleActive() ? Number(prefs.googleZ) || 0 : 0 });
  replaceDeckLayers('cables3d-', [new window.deck.PathLayer({
    id: 'cables3d', data, beforeId: 'points',
    getPath: (d) => d.path, getColor: (d) => d.color, getWidth: (d) => d.width,
    widthUnits: 'pixels', widthMinPixels: 1.5, capRounded: true, jointRounded: true, billboard: true,
    visible: map.getZoom() >= CABLE3D_ZOOM,
  })]);
}
let cable3dShown = null;
map.on('zoomend', () => {
  const show = map.getZoom() >= CABLE3D_ZOOM;
  if (show !== cable3dShown) { cable3dShown = show; drawCables3D(); }
});
// com relevo, a altura do terreno só fica conhecida depois que os blocos de relevo carregam
let elevKey = '';
map.on('idle', () => {
  if (!prefs.terrain || !state.deckReady) return;
  const k = `${map.getCenter().lng.toFixed(4)}:${map.getCenter().lat.toFixed(4)}:${map.getZoom().toFixed(1)}`;
  if (k === elevKey) return;
  elevKey = k;
  drawCables3D();
  if (photo3d.clouds.length) drawPhoto3D();
});

let tabTimer = null;
let tblTimer = null;
function renderTabSoon() { clearTimeout(tabTimer); tabTimer = setTimeout(renderTab, 180); }

function refreshDraft() {
  const f = [];
  const d = state.draft;
  if (d && d.coords.length) {
    const coords = state.hover ? [...d.coords, state.hover] : d.coords;
    if (coords.length >= 2) f.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} });
    for (const c of d.coords) f.push({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: {} });
  }
  if (state.tool === 'measure' && state.measure.length) {
    const coords = state.hover ? [...state.measure, state.hover] : state.measure;
    if (prefs.measureArea && coords.length >= 3) f.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[...coords, coords[0]]] }, properties: {} });
    if (coords.length >= 2) f.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: prefs.measureArea && coords.length >= 3 ? [...coords, coords[0]] : coords }, properties: {} });
    for (const c of state.measure) f.push({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: {} });
  }
  map.getSource('draft')?.setData({ type: 'FeatureCollection', features: f });
}

function refreshHandles() {
  let coords = [];
  if (state.overlayEdit) coords = store.project.overlays.find((o) => o.id === state.overlayEdit)?.coords || [];
  else if (state.sel?.type === 'cable' && state.tool === 'select') coords = store.cable(state.sel.id)?.coords || [];
  map.getSource('handles')?.setData(buildHandles(coords));
}

store.on((what) => {
  if (what === 'save-error') { toast('Não foi possível salvar no navegador (espaço cheio?). Exporte o projeto em JSON.', 'error', 8000); return; }
  if (what === 'saved') { markSaved(); updateStatus(); syncUndo(); return; }
  if (state.sel && !(state.sel.type === 'el' ? store.el(state.sel.id) : store.cable(state.sel.id))) state.sel = null;
  refreshMap(what === 'drag');
  if (what !== 'drag') {
    renderProps();
    if (prefs.drawerOpen && ['places', 'bom', 'layers', 'analysis'].includes(state.tab)) renderTabSoon();
    if (!tableEl.hidden) { clearTimeout(tblTimer); tblTimer = setTimeout(renderTable, 200); }
    syncUndo();
  }
  updateStatus();
});

/* ------------------------------------------------------------- interação ------------------------------------------------------------- */

const PICK_LAYERS = ['markers', 'points', 'net3d', 'cable-line', 'cable-ug', 'cable-casing'];
const HOVER_LAYERS = ['handles', 'markers', 'points', 'cable-line', 'cable-ug'];
let hoverQueued = false;

function pickAt(point, tol = 6) {
  const layers = PICK_LAYERS.filter((l) => map.getLayer(l));
  const feats = map.queryRenderedFeatures([[point.x - tol, point.y - tol], [point.x + tol, point.y + tol]], { layers });
  if (!feats.length) return null;
  // prioridade: elementos pontuais antes de cabos
  const el = feats.find((f) => f.properties.rtype === 'el');
  const f = el || feats[0];
  return { type: f.properties.rtype, id: f.properties.ref };
}

function snapAt(point, radius = 16, exclude = null) {
  let best = null, bestD = radius;
  for (const e of visibleProject().elements) {
    if (e.id === exclude || e.kind === 'marcador') continue;
    const p = map.project([e.lng, e.lat]);
    const d = Math.hypot(p.x - point.x, p.y - point.y);
    if (d < bestD || (best && d <= bestD + 2 && rank(e.kind) < rank(best.kind))) { best = e; bestD = Math.min(d, bestD); }
  }
  return best;
}
const rank = (k) => ({ pop: 0, ceo: 1, cto: 2, cliente: 3, reserva: 4, poste: 5 }[k] ?? 9);

function nextName(kind) {
  const short = KINDS[kind]?.short || 'Cabo';
  const list = kind === 'cabo' ? store.project.cables : store.project.elements.filter((e) => e.kind === kind);
  let n = list.length + 1;
  const names = new Set(list.map((x) => x.name));
  while (names.has(`${short}-${String(n).padStart(2, '0')}`)) n++;
  return `${short}-${String(n).padStart(2, '0')}`;
}

function makeElement(kind, lngLat, extra = {}) {
  const e = { id: uid('e'), pid: store.project.activeGroup, kind, name: nextName(kind), lng: lngLat[0], lat: lngLat[1], props: defaultProps(kind), ...extra };
  store.project.elements.push(e);
  return e;
}

function setTool(tool) {
  if (state.draft && state.draft.coords.length >= 2 && !tool.startsWith('cable') && tool !== 'drop') finishCable();
  state.tool = tool;
  state.draft = (tool === 'cable' || tool === 'drop') ? { coords: [], nodes: [] } : null;
  state.measure = [];
  state.overlayEdit = null;
  if (tool !== 'move') state.moveId = null;
  if (tool !== 'connect') state.connect = null;
  map.doubleClickZoom[(tool === 'select') ? 'enable' : 'disable']();
  map.getCanvas().style.cursor = tool === 'select' ? '' : 'crosshair';
  renderBanner();
  refreshMap();
  renderDock();
  syncCoverage();
}

function select_(sel) {
  state.sel = sel;
  refreshMap();
  renderProps();
}

map.on('click', (ev) => {
  if (state.drag?.moved) return;
  const p = ev.point;
  const ll = [ev.lngLat.lng, ev.lngLat.lat];
  const t = state.tool;

  if (t === 'select') {
    const hit = pickAt(p);
    if (hit && ev.originalEvent.shiftKey && hit.type === 'cable' && state.sel?.id === hit.id) { insertVertex(hit.id, ll, p); return; }
    select_(hit);
    return;
  }
  if (t.startsWith('add:')) { addElementAt(t.slice(4), p, ll); return; }
  if (t === 'move') { moveTo(p, ll); return; }
  if (t === 'connect') { connectClick(p); return; }
  if (t === 'cable' || t === 'drop') { addDraftPoint(p, ll); return; }
  if (t === 'measure') { state.measure.push(ll); renderBanner(); refreshDraft(); }
  if (t === 'viab') { setTool('select'); runViability(ll); return; }
  if (t === 'streetview') { const hit = pickAt(p); const e = hit?.type === 'el' ? store.el(hit.id) : null; openStreetView(e ? [e.lng, e.lat] : ll, e?.name); }
});

function addElementAt(kind, p, ll) {
  store.checkpoint();
  let pos = ll;
  const extra = {};
  if (['cto', 'ceo', 'reserva'].includes(kind)) {
    const pole = snapAt(p, 16);
    if (pole?.kind === 'poste') { pos = [pole.lng, pole.lat]; extra.poste = pole.id; }
  }
  const e = makeElement(kind, pos);
  // caixa colocada em cima de um poste: os cabos que passam pelo poste passam a passar pela caixa
  if (extra.poste) for (const c of store.project.cables) c.nodes = c.nodes.map((n) => (n === extra.poste ? e.id : n));
  store.changed();
  select_({ type: 'el', id: e.id });
  return e;
}

map.on('dblclick', (ev) => {
  if (state.tool === 'cable' || state.tool === 'drop') { ev.preventDefault(); finishCable(); }
  if (state.tool === 'measure') { ev.preventDefault(); }
  if (state.tool === 'select') {
    // duplo clique num item voa até ele (como no Google Earth)
    const hit = pickAt(ev.point);
    if (hit) { ev.preventDefault(); flyToSel(hit); }
  }
});

// botão direito: menu de contexto (se o botão direito foi arrastado, era giro da câmera)
let rightDown = null;
map.on('mousedown', (ev) => { if (ev.originalEvent.button === 2) rightDown = ev.point; });
map.on('contextmenu', (ev) => {
  ev.preventDefault();
  if (state.draft) { undoDraftPoint(); return; }
  if (rightDown && Math.hypot(ev.point.x - rightDown.x, ev.point.y - rightDown.y) > 4) return;
  const oe = ev.originalEvent;
  const ll = [ev.lngLat.lng, ev.lngLat.lat];
  const hit = pickAt(ev.point);
  if (hit) { select_(hit); itemMenu(hit, oe.clientX, oe.clientY); return; }
  showMenu(oe.clientX, oe.clientY, [
    'Adicionar aqui',
    ...['pop', 'ceo', 'cto', 'poste', 'reserva', 'cliente', 'marcador'].map((k) => ({ label: KINDS[k].label, color: KINDS[k].color, fn: () => addElementAt(k, ev.point, ll) })),
    '-',
    { label: 'Lançar cabo a partir daqui', icon: 'cable', fn: () => { setTool('cable'); addDraftPoint(ev.point, ll); } },
    { label: 'Medir a partir daqui', icon: 'measure', fn: () => { setTool('measure'); state.measure.push(ll); renderBanner(); refreshDraft(); } },
    { label: 'Viabilidade aqui (CTOs próximas)', icon: 'target', fn: () => runViability(ll) },
    { label: 'Foto da rua aqui', icon: 'streetview', fn: () => openStreetView(ll) },
    { label: 'Montar 3D das fotos aqui', icon: 'cube', fn: () => { const d = 0.0035; buildPhoto3D([ll[0] - d, ll[1] - d, ll[0] + d, ll[1] + d]); } },
    '-',
    { label: 'Centralizar aqui', icon: 'target', fn: () => map.easeTo({ center: ll, duration: 600 }) },
    { label: `Copiar ${ll[1].toFixed(6)}, ${ll[0].toFixed(6)}`, icon: 'copy', fn: () => copyText(`${ll[1].toFixed(6)}, ${ll[0].toFixed(6)}`) },
  ]);
});

/* ------------------------------------------- ligar cabos já lançados às caixas (CTO/CEO/POP) ------------------------------------------- */
const BOXES = ['cto', 'ceo', 'pop', 'reserva', 'cliente'];
/**
 * Liga o cabo à caixa: se um vértice já está na caixa (até 3 m) ou num poste onde a caixa está, ele passa a ser a caixa;
 * se o cabo passa perto, ganha um vértice na caixa; se termina perto, é estendido até ela.
 */
function connectCableToBox(cable, box, maxDist = 60) {
  const P = [box.lng, box.lat];
  if (cable.nodes.includes(box.id)) return { ok: false, msg: `${cable.name} já está ligado a ${box.name}.` };
  const n = nearestOnLine(cable.coords, P);
  const vNode = cable.nodes[n.vertex] && store.el(cable.nodes[n.vertex]);
  if (n.vdist <= 3 && (!vNode || ['poste', 'reserva', 'marcador'].includes(vNode.kind))) {
    cable.nodes[n.vertex] = box.id;
    cable.coords[n.vertex] = [...P];
    return { ok: true, msg: `${cable.name} ligado a ${box.name}.` };
  }
  if (n.dist > maxDist) return { ok: false, msg: `${box.name} está a ${fmtM(n.dist)} do cabo ${cable.name} (máx. ${maxDist} m).` };
  const last = cable.coords.length - 1;
  if (n.i === 1 && n.t <= 0.02 && dist(cable.coords[0], P) > 0.5) {
    cable.coords.unshift([...P]); cable.nodes.unshift(box.id);
    return { ok: true, msg: `${cable.name} estendido até ${box.name} (${fmtM(n.dist)}).` };
  }
  if (n.i === last && n.t >= 0.98 && dist(cable.coords[last], P) > 0.5) {
    cable.coords.push([...P]); cable.nodes.push(box.id);
    return { ok: true, msg: `${cable.name} estendido até ${box.name} (${fmtM(n.dist)}).` };
  }
  // passa pela caixa: novo vértice no lugar da caixa, entre os dois do trecho
  cable.coords.splice(n.i, 0, [...P]);
  cable.nodes.splice(n.i, 0, box.id);
  return { ok: true, msg: `${cable.name} agora passa por ${box.name}.` };
}

// desliga o cabo da caixa (o traçado fica; as fusões desse cabo na caixa são removidas)
function disconnectCable(cable, box) {
  store.checkpoint();
  cable.nodes = cable.nodes.map((nd) => (nd === box.id ? null : nd));
  if (Array.isArray(box.props.fusoes)) box.props.fusoes = box.props.fusoes.filter(([a, b]) => !a.startsWith(`c:${cable.id}:`) && !b.startsWith(`c:${cable.id}:`));
  store.changed();
  toast(`${cable.name} desligado de ${box.name}.`);
}

// modo "conectar": caixa escolhida → clique nos cabos; ou cabo escolhido → clique na caixa
function startConnect({ box = null, cable = null }) {
  setTool('connect');
  state.connect = { box: box?.id || null, cable: cable?.id || null };
  renderBanner();
}
// procura no ponto só itens de um tipo ('cable' ou 'el'), com tolerância maior
function pickType(point, type, tol = 10) {
  const layers = PICK_LAYERS.filter((l) => map.getLayer(l));
  const feats = map.queryRenderedFeatures([[point.x - tol, point.y - tol], [point.x + tol, point.y + tol]], { layers });
  const f = feats.find((x) => x.properties.rtype === type);
  return f ? { type, id: f.properties.ref } : null;
}
function connectClick(point) {
  const c = state.connect || {};
  const hit = c.box ? pickType(point, 'cable') : c.cable ? pickType(point, 'el') : pickAt(point, 9);
  const box = c.box ? store.el(c.box) : hit?.type === 'el' ? store.el(hit.id) : null;
  const cable = c.cable ? store.cable(c.cable) : hit?.type === 'cable' ? store.cable(hit.id) : null;
  if (c.box && hit?.type !== 'cable') { toast('Clique em cima de um cabo.', 'warn'); return; }
  if (c.cable && hit?.type !== 'el') { toast('Clique em cima de uma caixa.', 'warn'); return; }
  if (!box || !cable) return;
  store.checkpoint();
  const r = connectCableToBox(cable, box);
  if (r.ok) store.changed(); else store.history.pop();
  toast(r.msg, r.ok ? 'info' : 'warn', 6000);
  if (c.cable) { setTool('select'); select_({ type: 'el', id: box.id }); }
}

// em lote: liga às caixas os cabos que passam a até X m delas (ex.: KMZ importado com vértices fora do lugar)
function connectNearby(maxDist = 5) {
  const p = store.project;
  store.checkpoint();
  let n = 0;
  for (const box of p.elements.filter((e) => ['cto', 'ceo', 'pop'].includes(e.kind))) {
    for (const cable of p.cables) {
      if (cable.nodes.includes(box.id)) continue;
      const near = nearestOnLine(cable.coords, [box.lng, box.lat]);
      if (near.dist > maxDist) continue;
      if (connectCableToBox(cable, box, maxDist).ok) n++;
    }
  }
  if (n) store.changed(); else store.history.pop();
  toast(n ? `${n} ligações de cabo criadas (cabos a até ${maxDist} m das caixas).` : `Nenhum cabo solto a até ${maxDist} m das caixas.`, n ? 'info' : 'warn', 7000);
}

// caixa/reserva solta em cima de um poste: encaixa no poste e os cabos do poste passam a chegar nela
function placeOnPole(el) {
  if (!['cto', 'ceo', 'reserva'].includes(el.kind)) return false;
  // procura o poste sob a BASE do item (o mouse pode estar na cabeça do pino)
  const base = map.project([el.lng, el.lat]);
  const pole = snapAt(base, 14, el.id);
  if (pole?.kind !== 'poste') return false;
  store.moveElement(el.id, [pole.lng, pole.lat]);
  for (const c of store.project.cables) c.nodes = c.nodes.map((n, i) => { if (n === pole.id) { c.coords[i] = [pole.lng, pole.lat]; return el.id; } return n; });
  toast(`${el.name} instalada no poste ${pole.name}.`);
  return true;
}

// "Mover para…": o próximo clique no mapa define o novo local
function startMove(id) {
  setTool('move');
  state.moveId = id;
  renderBanner();
}
function moveTo(point, ll) {
  const el = store.el(state.moveId);
  if (!el) { setTool('select'); return; }
  store.checkpoint();
  store.moveElement(el.id, ll);
  placeOnPole(el);
  store.changed();
  setTool('select');
  select_({ type: 'el', id: el.id });
}

// ícone de cabo pintado na cor REAL do cabo (a do KMZ/escolhida; senão a do tipo)
function cableIcon(c, size = 18) {
  const ic = icon('cable', size);
  ic.style.color = cableColor(c);
  ic.style.strokeWidth = '2.6';
  return ic;
}

function copyText(t) {
  navigator.clipboard?.writeText(t).then(() => toast(`Copiado: ${t}`), () => toast(t));
}

function flyToSel(sel) {
  if (sel.type === 'el') {
    const e = store.el(sel.id);
    if (e) map.flyTo({ center: [e.lng, e.lat], zoom: Math.max(map.getZoom(), 19), pitch: 60, speed: 1.1, curve: 1.5, essential: true });
  } else {
    const c = store.cable(sel.id);
    if (c) fit(c.coords);
  }
}

function addDraftPoint(point, ll) {
  const d = state.draft;
  const snap = snapAt(point, 16);
  const pos = snap ? [snap.lng, snap.lat] : ll;
  const last = d.coords[d.coords.length - 1];
  if (last && dist(last, pos) < 0.5) return; // clique duplo / repetido
  d.coords.push(pos);
  d.nodes.push(snap ? snap.id : null);
  renderBanner();
  refreshDraft();
}

function undoDraftPoint() {
  if (!state.draft?.coords.length) return;
  state.draft.coords.pop();
  state.draft.nodes.pop();
  renderBanner();
  refreshDraft();
}

function finishCable() {
  const d = state.draft;
  if (!d || d.coords.length < 2) { toast('Um cabo precisa de pelo menos 2 pontos.', 'warn'); return; }
  const isDrop = state.tool === 'drop';
  store.checkpoint();
  const tipo = isDrop ? 'drop' : prefs.cableTipo;
  const props = { ...defaultCableProps(tipo), fibras: isDrop ? 1 : Number(prefs.cableFibras), lancamento: isDrop ? 'aereo' : prefs.cableLanc };
  const nodes = [...d.nodes];
  d.coords.forEach((c, i) => {
    if (nodes[i]) return;
    if (isDrop && i === d.coords.length - 1) nodes[i] = makeElement('cliente', c).id;
    else if (!isDrop && prefs.autoPoles && props.lancamento === 'aereo') nodes[i] = makeElement('poste', c, { props: { ...defaultProps('poste'), situacao: 'Existente' } }).id;
  });
  const cable = { id: uid('c'), pid: store.project.activeGroup, name: nextName('cabo'), coords: d.coords.map((c) => [...c]), nodes, props };
  store.project.cables.push(cable);
  store.changed();
  state.draft = { coords: [], nodes: [] };
  select_({ type: 'cable', id: cable.id });
  toast(`${cable.name} criado · ${fmtM(lineLength(cable.coords))}`);
  renderBanner();
}

function insertVertex(cableId, ll, point) {
  const c = store.cable(cableId);
  let best = 0, bestD = Infinity;
  for (let i = 1; i < c.coords.length; i++) {
    const a = map.project(c.coords[i - 1]), b = map.project(c.coords[i]);
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    const d = Math.hypot(a.x + t * dx - point.x, a.y + t * dy - point.y);
    if (d < bestD) { bestD = d; best = i; }
  }
  store.checkpoint();
  const snap = snapAt(point, 12);
  c.coords.splice(best, 0, snap ? [snap.lng, snap.lat] : ll);
  c.nodes.splice(best, 0, snap ? snap.id : null);
  store.changed();
}

// arrastar elementos selecionados, vértices de cabo e cantos da planta
map.on('mousedown', (ev) => {
  if (state.tool !== 'select' || ev.originalEvent.button !== 0) return;
  const tol = 7, p = ev.point;
  const box = [[p.x - tol, p.y - tol], [p.x + tol, p.y + tol]];
  const hf = map.queryRenderedFeatures(box, { layers: ['handles'] })[0];
  if (hf) {
    const i = hf.properties.i;
    if (ev.originalEvent.altKey && state.sel?.type === 'cable') {
      const c = store.cable(state.sel.id);
      if (c.coords.length > 2) { store.checkpoint(); c.coords.splice(i, 1); c.nodes.splice(i, 1); store.changed(); }
      ev.preventDefault();
      return;
    }
    state.drag = { kind: state.overlayEdit ? 'corner' : 'vertex', i, started: false, moved: false, start: p };
  } else {
    // qualquer item pode ser arrastado direto (não precisa selecionar antes); o selecionado tem prioridade
    const feats = map.queryRenderedFeatures(box, { layers: ['markers', 'points', 'net3d'].filter((l) => map.getLayer(l)) }).filter((x) => x.properties.rtype === 'el');
    const f = feats.find((x) => x.properties.ref === state.sel?.id) || feats[0];
    const el = f && store.el(f.properties.ref);
    if (el) {
      // guarda a distância entre o mouse e o ponto do item (pegar o pino pela "cabeça" não faz ele pular)
      const ep = map.project([el.lng, el.lat]);
      state.drag = { kind: 'el', id: el.id, started: false, moved: false, start: p, off: [ep.x - p.x, ep.y - p.y] };
    }
  }
  if (state.drag) { ev.preventDefault(); map.dragPan.disable(); }
});

map.on('mousemove', (ev) => {
  const ll = [ev.lngLat.lng, ev.lngLat.lat];
  state.cursor = ev.lngLat;
  if (state.drag) {
    const d = state.drag;
    // só começa a arrastar depois de 3 px: um clique simples continua sendo só seleção
    if (!d.started) {
      if (Math.hypot(ev.point.x - d.start.x, ev.point.y - d.start.y) < 3) return;
      store.checkpoint();
      d.started = true;
      if (d.kind === 'el') { state.sel = { type: 'el', id: d.id }; renderProps(); }
      map.getCanvas().style.cursor = 'grabbing';
    }
    d.moved = true;
    if (d.kind === 'el') {
      const t = map.unproject([ev.point.x + d.off[0], ev.point.y + d.off[1]]);
      store.moveElement(d.id, [t.lng, t.lat]);
    }
    else if (d.kind === 'vertex') { const c = store.cable(state.sel.id); c.coords[d.i] = ll; c.nodes[d.i] = null; }
    else if (d.kind === 'corner') { const o = store.project.overlays.find((x) => x.id === state.overlayEdit); o.coords[d.i] = ll; map.getSource(`ov-${o.id}`)?.setCoordinates(o.coords); }
    store.changed('drag');
    return;
  }
  if (state.draft || state.tool === 'measure') {
    const snap = state.draft ? snapAt(ev.point, 16) : null;
    state.hover = snap ? [snap.lng, snap.lat] : ll;
    map.getCanvas().style.cursor = snap ? 'copy' : 'crosshair';
    refreshDraft();
    if (state.tool === 'measure') renderBanner();
  } else if (state.tool === 'select' && !hoverQueued) {
    hoverQueued = true;
    const pt = ev.point;
    requestAnimationFrame(() => {
      hoverQueued = false;
      const hit = map.queryRenderedFeatures([[pt.x - 5, pt.y - 5], [pt.x + 5, pt.y + 5]], { layers: HOVER_LAYERS.filter((l) => map.getLayer(l)) });
      // mãozinha sobre itens arrastáveis (pinos, postes, vértices); dedo sobre cabos
      map.getCanvas().style.cursor = hit.some((f) => f.layer.id === 'handles' || f.properties.rtype === 'el') ? 'grab' : hit.length ? 'pointer' : '';
    });
  }
  throttledStatus();
});

map.on('mouseup', (ev) => {
  const d = state.drag;
  if (!d) return;
  map.dragPan.enable();
  if (d.moved && d.kind === 'el') {
    const el = store.el(d.id);
    if (el) placeOnPole(el);
    map.getCanvas().style.cursor = 'grab';
  }
  if (d.moved && d.kind === 'vertex') {
    const c = store.cable(state.sel.id);
    const snap = snapAt(ev.point, 14);
    if (snap) { c.coords[d.i] = [snap.lng, snap.lat]; c.nodes[d.i] = snap.id; }
  }
  if (d.moved) store.changed();
  setTimeout(() => { state.drag = null; }, 0);
});

map.on('moveend', () => {
  prefs.view = { center: map.getCenter().toArray(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
  savePrefs();
  updateStatus();
});

document.addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); e.shiftKey ? store.redo() : store.undo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); store.redo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); document.activeElement?.blur?.(); setTimeout(saveEdits, 0); return; }
  if (typing || document.querySelector('.modal-back')) return;
  if (e.key === 'Escape' && state.drag?.started) {
    // cancela o arrasto: volta ao lugar de antes
    state.drag = null;
    map.dragPan.enable();
    store.undo();
    map.getCanvas().style.cursor = '';
    return;
  }
  if (e.key === 'Escape' && state.tool === 'select' && !sv.hidden) { closeStreetView(); return; }
  if (e.key === 'Escape') { if (state.draft?.coords.length) { state.draft = { coords: [], nodes: [] }; renderBanner(); refreshDraft(); } else setTool('select'); return; }
  if (e.key === 'Enter' && state.draft) { finishCable(); return; }
  if (e.key === 'Backspace' && state.draft) { e.preventDefault(); undoDraftPoint(); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && state.sel) { e.preventDefault(); deleteSelection(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toUpperCase();
  if (k === 'V') setTool('select');
  else if (k === 'K') setTool('cable');
  else if (k === 'D') setTool('drop');
  else if (k === 'N') setTool('measure');
  else if (k === 'S') setTool('streetview');
  else {
    const kind = KIND_ORDER.find((x) => KINDS[x].key === k);
    if (kind) setTool(`add:${kind}`);
  }
});

function deleteSelection() {
  const s = state.sel;
  if (!s) return;
  store.checkpoint();
  if (s.type === 'el') {
    const e = store.el(s.id);
    // cabos cuja ponta era o cliente/poste continuam existindo; só perdem a ligação
    store.removeElement(s.id);
    toast(`${e?.name || 'Elemento'} excluído.`);
  } else {
    store.removeCable(s.id);
    toast('Cabo excluído.');
  }
  state.sel = null;
  store.changed();
}

/* --------------------------------------------------------------- status --------------------------------------------------------------- */

const statusEl = document.getElementById('status');
let stT = 0;
function throttledStatus() { const n = performance.now(); if (n - stT > 120) { stT = n; updateStatus(); } }
let totalsKey = '', totalsText = '';
let savedAt = null;
function markSaved() { savedAt = new Date(); }
const dms = (v, neg, pos) => {
  const a = Math.abs(v), d = Math.floor(a), mf = (a - d) * 60, m = Math.floor(mf), sec = (mf - m) * 60;
  return `${d}°${String(m).padStart(2, '0')}'${sec.toFixed(1).padStart(4, '0')}"${v < 0 ? neg : pos}`;
};
// altitude aproximada da câmera (como o "Câmera: … m" do Google Earth)
function cameraAltitude() {
  const lat = map.getCenter().lat;
  const mpp = (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
  const H = map.getCanvas().clientHeight;
  let fov = map.transform?.fov ?? 36.87;
  if (fov < 3.2) fov = (fov * 180) / Math.PI;
  const dist = ((H / 2) * mpp) / Math.tan(((fov / 2) * Math.PI) / 180);
  return dist * Math.cos((map.getPitch() * Math.PI) / 180);
}
function updateStatus() {
  const c = state.cursor;
  const p = store.project;
  const key = `${p.elements.length}:${p.cables.length}:${p.cables.reduce((t, x) => t + x.coords.length, 0)}`;
  if (key !== totalsKey) {
    totalsKey = key;
    totalsText = `${p.elements.length} elementos · ${p.cables.length} cabos · ${fmtM(p.cables.reduce((t, x) => t + lineLength(x.coords), 0))}`;
  }
  const parts = [
    store.dirty
      ? h('span', { class: 'save pending' }, `${store.edits || ''} ${store.edits === 1 ? 'edição não salva' : 'edições não salvas'} — clique em "Salvar edições" (Ctrl+S)`.trim())
      : h('span', { class: `save${savedAt ? ' ok' : ''}` }, savedAt ? `Edições salvas às ${savedAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : 'Tudo salvo'),
    h('span', null, totalsText),
    h('span', null, `Câmera: ${fmtM(cameraAltitude())}`),
  ];
  if (c) {
    parts.push(h('span', null, `${dms(c.lat, 'S', 'N')}  ${dms(c.lng, 'O', 'L')}`));
    parts.push(h('span', null, fmtUTM(c.lat, c.lng)));
    const z = prefs.terrain ? map.queryTerrainElevation?.(c) : null;
    if (z != null) parts.push(h('span', null, `alt. ${Math.round(z / (Number(prefs.exaggeration) || 1))} m`));
  }
  statusEl.replaceChildren(...parts);
}
map.on('move', throttledStatus);

/* --------------------------------------------------------------- banner -------------------------------------------------------------- */

const banner = document.getElementById('banner');
function renderBanner() {
  const t = state.tool;
  if (t === 'select') { banner.hidden = true; return; }
  banner.hidden = false;
  if (t.startsWith('add:')) {
    const k = t.slice(4);
    clear(banner, h('span', { class: 'swatch', style: { background: KINDS[k].color } }), h('b', null, `Adicionar ${KINDS[k].label}`),
      h('span', { class: 'muted' }, ['cto', 'ceo', 'reserva'].includes(k) ? 'clique no mapa — perto de um poste, encaixa nele' : 'clique no mapa'),
      h('button', { class: 'btn xs', onclick: () => setTool('select') }, 'Concluir (Esc)'));
    return;
  }
  if (t === 'connect') {
    const c = state.connect || {};
    const what = c.box ? `clique nos cabos que chegam em ${store.el(c.box)?.name || 'caixa'}` : c.cable ? `clique na caixa onde ${store.cable(c.cable)?.name || 'o cabo'} chega` : 'clique na caixa e no cabo';
    clear(banner, icon('link', 18), h('b', null, 'Conectar cabo'), h('span', { class: 'muted' }, what),
      h('button', { class: 'btn xs primary', onclick: () => { const b = c.box; setTool('select'); if (b) select_({ type: 'el', id: b }); } }, 'Concluir (Esc)'));
    return;
  }
  if (t === 'viab') {
    clear(banner, icon('target', 18), h('b', null, 'Viabilidade'), h('span', { class: 'muted' }, 'clique no endereço do cliente'),
      h('button', { class: 'btn xs', onclick: () => setTool('select') }, 'Cancelar (Esc)'));
    return;
  }
  if (t === 'move') {
    const el = store.el(state.moveId);
    clear(banner, icon('select', 18), h('b', null, `Mover ${el?.name || ''}`), h('span', { class: 'muted' }, 'clique no novo local (sobre um poste, a caixa se instala nele)'),
      h('button', { class: 'btn xs', onclick: () => setTool('select') }, 'Cancelar (Esc)'));
    return;
  }
  if (t === 'streetview') {
    clear(banner, h('b', null, 'Street View'), h('span', { class: 'muted' }, mapillaryToken() || googleKey() ? 'clique em uma rua ou elemento para ver a foto real no painel' : 'clique numa rua: o Street View do Google abre numa janela ao lado (grátis)'),
      h('button', { class: 'btn xs', onclick: () => setTool('select') }, 'Sair (Esc)'));
    return;
  }
  if (t === 'measure') {
    const coords = state.hover ? [...state.measure, state.hover] : state.measure;
    const area = prefs.measureArea && coords.length >= 3;
    clear(banner, icon('measure', 18), h('b', null, 'Medir'),
      select([['0', 'Distância'], ['1', 'Área']], prefs.measureArea ? '1' : '0', (x) => { prefs.measureArea = x === '1'; savePrefs(); renderBanner(); refreshDraft(); }),
      h('span', { class: 'pill' }, area ? fmtArea(polygonArea(coords)) : fmtM(lineLength(coords))),
      area ? h('span', { class: 'pill' }, `perímetro ${fmtM(lineLength([...coords, coords[0]]))}`) : null,
      h('span', { class: 'muted' }, 'clique para adicionar pontos'),
      h('button', { class: 'btn xs', onclick: () => { state.measure = []; renderBanner(); refreshDraft(); } }, 'Limpar'),
      h('button', { class: 'btn xs', onclick: () => setTool('select') }, 'Sair (Esc)'));
    return;
  }
  const d = state.draft;
  const len = d ? lineLength(d.coords) : 0;
  if (t === 'drop') {
    clear(banner, h('span', { class: 'swatch', style: { background: CABLE_TYPES.drop.color } }), h('b', null, 'Drop'),
      h('span', { class: 'muted' }, 'clique na CTO, nos postes e no cliente (cria o cliente se não existir) · duplo clique/Enter conclui'),
      h('span', { class: 'pill' }, `${d.coords.length} pts · ${fmtM(len)}`),
      h('button', { class: 'btn xs primary', onclick: finishCable }, 'Concluir'),
      h('button', { class: 'btn xs', onclick: () => setTool('select') }, 'Cancelar'));
    return;
  }
  clear(banner, h('span', { class: 'swatch', style: { background: CABLE_TYPES[prefs.cableTipo].color } }), h('b', null, 'Cabo'),
    select(Object.entries(CABLE_TYPES).filter(([k]) => k !== 'drop').map(([k, v]) => [k, v.label]), prefs.cableTipo, (v) => { prefs.cableTipo = v; savePrefs(); renderBanner(); }),
    select(FIBER_COUNTS.map((n) => [n, `${n} FO`]), prefs.cableFibras, (v) => { prefs.cableFibras = Number(v); savePrefs(); }),
    select([['aereo', 'Aéreo'], ['subterraneo', 'Subterrâneo']], prefs.cableLanc, (v) => { prefs.cableLanc = v; savePrefs(); }),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: prefs.autoPoles, onchange: (e) => { prefs.autoPoles = e.target.checked; savePrefs(); } }), 'criar postes nos vértices'),
    h('span', { class: 'pill' }, `${d.coords.length} pts · ${fmtM(len)}`),
    h('button', { class: 'btn xs primary', onclick: finishCable }, 'Concluir (Enter)'),
    h('button', { class: 'btn xs', onclick: undoDraftPoint }, 'Desfazer ponto'),
    h('button', { class: 'btn xs', onclick: () => setTool('select') }, 'Sair'));
}

/* ------------------------------------------------------------ propriedades ----------------------------------------------------------- */

const right = document.getElementById('right');
const propsEl = document.getElementById('props');
const propsTitle = document.getElementById('props-title');
document.getElementById('props-close').onclick = () => select_(null);

function bindInput(obj, key, { type = 'text', num = false, after } = {}) {
  const inp = type === 'textarea' ? h('textarea', null) : h('input', { type });
  inp.value = obj[key] ?? '';
  inp.addEventListener('change', () => {
    store.checkpoint();
    obj[key] = num ? Number(inp.value) : inp.value;
    after?.();
    store.changed('props');
  });
  return inp;
}
function bindSelect(obj, key, options, { num = false, after } = {}) {
  return select(options, obj[key], (v) => { store.checkpoint(); obj[key] = num ? Number(v) : v; after?.(); store.changed('props'); });
}

function googleLinks(lat, lng) {
  return h('div', { class: 'row' },
    h('a', { class: 'btn xs', target: '_blank', rel: 'noopener', href: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` }, 'Google Maps'),
    h('a', { class: 'btn xs', target: '_blank', rel: 'noopener', href: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lng}` }, 'Street View'),
    h('a', { class: 'btn xs', target: '_blank', rel: 'noopener', href: `https://earth.google.com/web/@${lat},${lng},30a,300d,35y,0h,60t,0r` }, 'Google Earth'));
}

const propsDot = document.getElementById('props-dot');
function renderProps() {
  const s = state.sel;
  // o painel flutua sobre o mapa: nada de redimensionar o WebGL a cada seleção
  if (!s) { right.hidden = true; document.body.classList.remove('props-open'); return; }
  right.hidden = false;
  document.body.classList.add('props-open');
  if (s.type === 'el') {
    const e = store.el(s.id);
    propsDot.style.background = e ? elColor(e) : '#fff';
    renderElementProps(e);
  } else {
    const c = store.cable(s.id);
    propsDot.style.background = c ? cableColor(c) : '#fff';
    renderCableProps(c);
  }
}

function renderElementProps(e) {
  if (!e) return;
  propsTitle.textContent = KINDS[e.kind]?.label || 'Elemento';
  const P = e.props;
  const cables = store.cablesAt(e.id);
  const parts = [
    field('Nome', bindInput(e, 'name')),
    field('Tipo', select(KIND_ORDER.map((k) => [k, KINDS[k].label]), e.kind, (v) => {
      store.checkpoint(); e.kind = v; e.props = { ...defaultProps(v), ...e.props }; store.changed();
    })),
  ];
  if (e.kind !== 'poste') {
    const colorInp = h('input', { type: 'color', value: elColor(e) });
    colorInp.addEventListener('change', () => { store.checkpoint(); P.cor = colorInp.value; delete P.corOrigem; store.changed('props'); });
    const samePon = P.pon ? store.project.elements.filter((x) => x !== e && x.props.pon === P.pon) : [];
    parts.push(h('div', { class: 'grid2' },
      ['cto', 'ceo', 'pop', 'cliente'].includes(e.kind) ? field('PON', bindInput(P, 'pon'), 'ex.: OLT1 0/1/3') : h('span'),
      field(P.corOrigem === 'cabo' ? 'Cor no mapa (do cabo da PON)' : 'Cor no mapa', h('div', { class: 'row' }, colorInp,
        P.cor ? h('button', { class: 'btn xs', title: 'Voltar à cor padrão do tipo', onclick: () => { store.checkpoint(); delete P.cor; store.changed('props'); } }, 'padrão') : null))),
    field('Ícone no mapa', h('div', { class: 'row', style: { flexWrap: 'nowrap' } },
      iconPreviewImg(iconIdFor(store.project, e), e.kind, elColor(e)),
      h('button', { class: 'btn xs', onclick: () => pickIcon(e.kind, iconIdFor(store.project, e), (id) => { store.checkpoint(); P.icone = id; store.changed('props'); }) }, 'Trocar'),
      P.icone ? h('button', { class: 'btn xs', title: 'Usar o ícone do tipo', onclick: () => { store.checkpoint(); delete P.icone; store.changed('props'); } }, 'do tipo') : null)),
    samePon.length ? h('button', { class: 'btn xs', style: { marginBottom: '12px' }, onclick: () => {
      store.checkpoint(); for (const x of samePon) x.props.cor = elColor(e); store.changed();
      toast(`Cor aplicada a ${samePon.length} elementos da PON ${P.pon}.`);
    } }, `Aplicar esta cor às outras ${samePon.length} caixas da PON ${P.pon}`) : null);
  }
  if (e.kind === 'pop') {
    parts.push(
      h('button', { class: 'btn primary block', style: { marginBottom: '12px' }, onclick: () => openPop(e.id, () => renderProps()) }, icon('pop', 17),
        `Equipamentos e conexões (${(P.equip || []).length} equip. · ${(P.conexoes || []).length} conexões)`),
      h('div', { class: 'grid2' }, field('OLT', bindInput(P, 'olt')), field('PON / slot', bindInput(P, 'pon'))), field('Potência Tx (dBm)', bindInput(P, 'potenciaTx', { type: 'number', num: true })), field('Endereço', bindInput(P, 'endereco')));
  }
  if (e.kind === 'cto') {
    const u = ctoUsage(store.project, e);
    parts.push(h('div', { class: 'grid2' }, field('Modelo', bindInput(P, 'modelo')), field('Portas', bindSelect(P, 'portas', [8, 16, 24, 32], { num: true }))),
      h('div', { class: 'stat' }, h('span', null, 'Ocupação (drops)'), h('b', null, `${u.usadas} / ${u.total}`)), field('Endereço', bindInput(P, 'endereco')));
  }
  if (e.kind === 'ceo') parts.push(h('div', { class: 'grid2' }, field('Modelo', bindInput(P, 'modelo')), field('Capacidade (fusões)', bindSelect(P, 'capacidade', [12, 24, 48, 72, 96, 144, 288], { num: true }))), field('Bandejas', bindInput(P, 'bandejas', { type: 'number', num: true })));
  if (e.kind === 'poste') parts.push(h('div', { class: 'grid2' }, field('Nº / plaqueta', bindInput(P, 'numero')), field('Altura (m)', bindInput(P, 'altura', { type: 'number', num: true }))),
    h('div', { class: 'grid2' }, field('Material', bindSelect(P, 'material', ['Concreto', 'Madeira', 'Metálico', 'Fibra'])), field('Situação', bindSelect(P, 'situacao', ['Existente', 'Novo', 'A substituir']))),
    field('Proprietário', bindInput(P, 'proprietario')));
  if (e.kind === 'reserva') parts.push(field('Metros de reserva', bindInput(P, 'metros', { type: 'number', num: true })));
  if (e.kind === 'cliente') parts.push(h('div', { class: 'grid2' }, field('Contrato / login', bindInput(P, 'contrato')), field('Porta CTO', bindInput(P, 'porta'))), field('Endereço', bindInput(P, 'endereco')));

  if (e.kind === 'ceo' || e.kind === 'cto') {
    P.splitters ||= [];
    parts.push(h('h4', null, 'Splitters'),
      ...P.splitters.map((sp, i) => h('div', { class: 'row' }, h('span', null, `#${i + 1}`), bindSelect(sp, 'tipo', SPLITTERS),
        h('button', { class: 'btn xs', onclick: () => { store.checkpoint(); P.splitters.splice(i, 1); store.changed('props'); } }, 'remover'))),
      h('div', { class: 'row' }, h('button', { class: 'btn xs', onclick: () => { store.checkpoint(); P.splitters.push({ id: uid('s'), tipo: e.kind === 'cto' ? '1x8' : '1x4' }); store.changed('props'); } }, '+ splitter'),
        h('button', { class: 'btn primary', onclick: () => openSplice(e.id, () => renderProps()) }, `Diagrama de fusões (${(P.fusoes || []).length})`)));
  }
  if (e.kind === 'ceo' || e.kind === 'cto' || e.kind === 'cliente') {
    const b = powerBudget(store.project, e);
    parts.push(h('h4', null, 'Orçamento óptico (estimativa)'));
    if (!b) parts.push(h('p', { class: 'muted' }, 'Sem caminho de cabos até um POP. Ligue a caixa à rede para calcular.'));
    else parts.push(h('table', { class: 'budget' }, h('tbody', null,
      h('tr', null, h('td', null, `Tx ${b.pop.name}`), h('td', null, `${b.tx.toFixed(1)} dBm`)),
      h('tr', null, h('td', null, `Fibra ${fmtM(b.distance)} × ${LOSS.fibraDbKm} dB/km`), h('td', null, `−${b.fibra.toFixed(2)} dB`)),
      h('tr', null, h('td', null, `Fusões (${b.boxes + 1} caixas)`), h('td', null, `−${b.fusoes.toFixed(2)} dB`)),
      h('tr', null, h('td', null, 'Conectores'), h('td', null, `−${b.conectores.toFixed(2)} dB`)),
      h('tr', null, h('td', null, `Splitters ${b.splitterList.join(', ') || '—'}`), h('td', null, `−${b.splitter.toFixed(2)} dB`)),
      h('tr', null, h('td', null, h('b', null, 'Sinal estimado')), h('td', null, h('span', { class: `badge ${b.ok ? 'ok' : 'bad'}` }, `${b.rx.toFixed(2)} dBm`))))));
  }
  if (BOXES.includes(e.kind)) {
    // cabos soltos que passam perto (sugestão para ligar com um clique)
    const near = store.project.cables.filter((c) => !c.nodes.includes(e.id))
      .map((c) => ({ c, d: nearestOnLine(c.coords, [e.lng, e.lat]).dist })).filter((x) => x.d <= 30).sort((a2, b2) => a2.d - b2.d).slice(0, 6);
    parts.push(h('h4', null, `Cabos conectados (${cables.length})`),
      ...cables.map((c) => h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '4px' } },
        h('button', { class: 'list-item', style: { flex: 1, minWidth: 0 }, onclick: () => select_({ type: 'cable', id: c.id }) }, cableIcon(c), c.name, h('small', null, `${c.props.fibras} FO`)),
        h('button', { class: 'btn xs', title: 'Desligar este cabo da caixa (o traçado fica)', onclick: () => disconnectCable(c, e) }, 'desligar'))),
      h('button', { class: 'btn block', style: { margin: '6px 0' }, onclick: () => startConnect({ box: e }) }, icon('link', 16), 'Conectar cabo (clique no cabo no mapa)'),
      near.length ? h('div', { class: 'hint', style: { padding: '8px 10px' } },
        h('p', { class: 'muted', style: { margin: '0 0 6px' } }, 'Cabos que passam perto e não estão ligados:'),
        ...near.map(({ c, d }) => h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '6px', marginBottom: '4px' } },
          cableIcon(c, 16),
          h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${c.name} · ${c.props.fibras} FO`),
          h('small', { class: 'muted' }, fmtM(d)),
          h('button', { class: 'btn xs primary', onclick: () => { store.checkpoint(); const r = connectCableToBox(c, e); if (r.ok) store.changed(); else store.history.pop(); toast(r.msg, r.ok ? 'info' : 'warn'); } }, 'ligar')))) : null);
  } else if (cables.length) {
    parts.push(h('h4', null, `Cabos conectados (${cables.length})`),
      ...cables.map((c) => h('button', { class: 'list-item', onclick: () => select_({ type: 'cable', id: c.id }) }, cableIcon(c), c.name, h('small', null, `${c.props.fibras} FO`))));
  }
  parts.push(h('h4', null, 'Observações'), bindInput(P, 'obs', { type: 'textarea' }));
  if (P.kml && Object.keys(P.kml).length) parts.push(h('details', null, h('summary', { class: 'muted' }, 'Dados do KML de origem'), h('table', null, h('tbody', null, Object.entries(P.kml).map(([k, v2]) => h('tr', null, h('td', null, k), h('td', null, String(v2))))))));
  parts.push(h('h4', null, 'Localização'), h('p', { class: 'muted' }, `${e.lat.toFixed(6)}, ${e.lng.toFixed(6)}`),
    h('button', { class: 'btn primary', style: { marginBottom: '6px' }, onclick: () => openStreetView([e.lng, e.lat], e.name) }, 'Street View neste ponto'), googleLinks(e.lat, e.lng),
    h('div', { class: 'row', style: { marginTop: '14px' } },
      h('button', { class: 'btn', onclick: () => map.flyTo({ center: [e.lng, e.lat], zoom: 19, pitch: 65 }) }, 'Centralizar'),
      h('button', { class: 'btn danger', onclick: deleteSelection }, 'Excluir')));
  clear(propsEl, parts);
}

function renderCableProps(c) {
  if (!c) return;
  propsTitle.textContent = 'Cabo óptico';
  const P = c.props;
  const L = cableLength(store.project, c);
  const names = c.nodes.map((n) => n && store.el(n)).filter((e) => e && e.kind !== 'poste');
  const first = c.nodes[0] && store.el(c.nodes[0]), last = c.nodes[c.nodes.length - 1] && store.el(c.nodes[c.nodes.length - 1]);
  const poles = c.nodes.filter((n) => n && store.el(n)?.kind === 'poste').length;
  clear(propsEl,
    field('Nome', bindInput(c, 'name')),
    h('div', { class: 'grid2' },
      field('Tipo', bindSelect(P, 'tipo', Object.entries(CABLE_TYPES).map(([k, v2]) => [k, v2.label]), { after: () => { P.altura = CABLE_TYPES[P.tipo].altura; } })),
      field('Fibras', bindSelect(P, 'fibras', FIBER_COUNTS.map((n) => [n, `${n} FO`]), { num: true }))),
    h('div', { class: 'grid2' },
      field('Lançamento', bindSelect(P, 'lancamento', [['aereo', 'Aéreo'], ['subterraneo', 'Subterrâneo']])),
      field('Altura no poste (m)', bindInput(P, 'altura', { type: 'number', num: true }))),
    h('div', { class: 'grid2' },
      field('Modelo', bindInput(P, 'modelo'), 'ex.: AS-80, AS-120, Fig. 8'),
      field('Reserva extra (m)', bindInput(P, 'reserva', { type: 'number', num: true }))),
    field('Cor no mapa', h('div', { class: 'row' }, bindInput(P, 'cor', { type: 'color' }), h('button', { class: 'btn xs', onclick: () => { store.checkpoint(); P.cor = ''; store.changed('props'); } }, 'padrão do tipo'))),
    h('h4', null, 'Metragem'),
    h('div', { class: 'stat' }, h('span', null, 'Traçado'), h('b', null, fmtM(L.tracado))),
    h('div', { class: 'stat' }, h('span', null, 'Reservas técnicas'), h('b', null, fmtM(L.reservas))),
    h('div', { class: 'stat' }, h('span', null, 'Catenária (3%)'), h('b', null, fmtM(L.folga))),
    h('div', { class: 'stat' }, h('span', null, 'Total para lançamento'), h('b', null, fmtM(L.total))),
    h('div', { class: 'stat' }, h('span', null, 'Postes no trajeto'), h('b', null, poles)),
    h('h4', null, 'Trajeto'),
    h('p', null, `${first?.name || 'ponta livre'} → ${last?.name || 'ponta livre'}`),
    ...names.map((e) => h('button', { class: 'list-item', onclick: () => select_({ type: 'el', id: e.id }) }, h('span', { class: 'swatch', style: { background: KINDS[e.kind].color } }), e.name, h('small', null, KINDS[e.kind].short))),
    h('p', { class: 'hint' }, 'Arraste os pontos brancos para mudar o traçado (soltando sobre um poste/caixa, o cabo se liga a ele). ', h('b', null, 'Shift+clique'), ' no cabo insere um ponto; ', h('b', null, 'Alt+clique'), ' em um ponto o remove.'),
    h('h4', null, 'Observações'), bindInput(P, 'obs', { type: 'textarea' }),
    h('div', { class: 'row', style: { marginTop: '14px' } },
      h('button', { class: 'btn', onclick: () => { store.checkpoint(); c.coords.reverse(); c.nodes.reverse(); store.changed(); } }, 'Inverter sentido'),
      h('button', { class: 'btn', onclick: () => fit(c.coords) }, 'Enquadrar'),
      h('button', { class: 'btn danger', onclick: deleteSelection }, 'Excluir')));
}

function fit(coords) {
  const b = bboxOf(coords);
  if (b) map.fitBounds(b, { padding: 80, maxZoom: 19, pitch: map.getPitch() });
}

/* ------------------------------------------------ barra lateral e painéis (como o Google Earth) ------------------------------------------------ */

const panel = document.getElementById('panel');
const panelBody = document.getElementById('panel-body');
const panelTitle = document.getElementById('panel-title');
const PANELS = {
  places: ['folder', 'Projetos', 'Projetos'],
  style: ['map', 'Estilo do mapa', 'Estilo'],
  layers: ['layers', 'Camadas e dados', 'Camadas'],
  analysis: ['target', 'Análises da rede', 'Análises'],
  bom: ['bom', 'Materiais e sinal', 'Materiais'],
  help: ['help', 'Como usar', 'Ajuda'],
  settings: ['settings', 'Configurações', 'Ajustes'],
};
const railBtn = (id, ic, label, onclick) => h('button', { class: 'rail-btn', dataset: { panel: id }, 'aria-label': label, onclick },
  h('span', { class: 'ico-wrap' }, icon(ic, 22)), label);
document.getElementById('rail-items').append(
  railBtn('search', 'search', 'Pesquisar', () => { searchInp.focus(); searchInp.select(); }),
  ...['places', 'style', 'layers', 'analysis'].map((id) => railBtn(id, PANELS[id][0], PANELS[id][2], () => openTab(id))),
  railBtn('table', 'list', 'Tabela', () => toggleTable()),
  railBtn('bom', PANELS.bom[0], PANELS.bom[2], () => openTab('bom')));
document.getElementById('rail-bottom').append(...['help', 'settings'].map((id) => railBtn(id, PANELS[id][0], PANELS[id][2], () => openTab(id))));
document.getElementById('panel-close').appendChild(icon('close', 18));
document.getElementById('panel-close').onclick = () => setDrawer(false);

function setDrawer(open) {
  prefs.drawerOpen = open; savePrefs();
  panel.hidden = !open;
  syncTabs();
  if (open) renderTab();
}
function openTab(id) {
  if (prefs.drawerOpen && state.tab === id) { setDrawer(false); return; }
  state.tab = id; prefs.drawerTab = id;
  setDrawer(true);
}
function syncTabs() {
  for (const b of document.querySelectorAll('.rail-btn[data-panel]:not([data-panel=table])')) b.classList.toggle('active', prefs.drawerOpen && b.dataset.panel === state.tab);
  panelTitle.textContent = PANELS[state.tab]?.[1] || '';
}
function renderTab() {
  clearTimeout(tabTimer);
  if (!prefs.drawerOpen) return;
  syncTabs();
  const st = panelBody.scrollTop;
  const fn = { places: placesPanel, style: stylePanel, layers: layersPanel, analysis: analysisPanel, bom: bomTab, help: helpTab, settings: settingsPanel }[state.tab] || placesPanel;
  clear(panelBody, fn());
  panelBody.scrollTop = st;
}

/* --------------------------------------------- barra de ferramentas (como a do Google Earth Pro) --------------------------------------------- */

const toolbar = document.getElementById('toolbar');
const TOOLS = [
  ['select', 'select', 'Selecionar e mover', 'V'],
  '|',
  ...KIND_ORDER.map((k) => [`add:${k}`, k, `Adicionar ${KINDS[k].label}`, KINDS[k].key, () => KINDS[k].color]),
  '|',
  ['cable', 'cable', 'Lançar cabo', 'K', () => CABLE_TYPES[prefs.cableTipo].color],
  ['drop', 'drop', 'Drop até o cliente', 'D', () => CABLE_TYPES.drop.color],
  '|',
  ['measure', 'measure', 'Medir distância', 'N'],
  ['streetview', 'streetview', 'Foto da rua', 'S'],
  '|', 'undo', 'redo', '|', 'save', 'discard',
];
let undoBtn = null, redoBtn = null, saveBtn = null, discardBtn = null;

// edições só são gravadas quando o usuário manda (botão "Salvar edições" ou Ctrl+S)
async function saveEdits() {
  if (!store.dirty) { toast('Nada para salvar: tudo já está salvo.'); return; }
  await store.save();
  if (!store.dirty) toast('Edições salvas.');
}
async function discardEdits() {
  if (!store.dirty) { toast('Não há edições pendentes.'); return; }
  if (!confirm(`Descartar ${store.edits || 'as'} edições não salvas e voltar ao último salvamento?`)) return;
  for (const o of store.project.overlays) removeOverlayLayer(o);
  state.sel = null;
  await store.discard();
  for (const o of store.project.overlays) addOverlayLayer(o);
  drawExtLayers();
  toast('Edições descartadas: o projeto voltou ao último salvamento.');
}
window.addEventListener('beforeunload', (e) => { if (store.dirty) { e.preventDefault(); e.returnValue = ''; } });
function renderToolbar() {
  document.getElementById('ctl-pegman').classList.toggle('active', state.tool === 'streetview');
  clear(toolbar, TOOLS.map((t) => {
    if (t === '|') return h('span', { class: 'tb-sep' });
    if (t === 'undo') return (undoBtn = h('button', { class: 'tb-btn', dataset: { tip: 'Desfazer', key: 'Ctrl+Z' }, 'aria-label': 'Desfazer', onclick: () => store.undo() }, icon('undo', 19)));
    if (t === 'redo') return (redoBtn = h('button', { class: 'tb-btn', dataset: { tip: 'Refazer', key: 'Ctrl+Y' }, 'aria-label': 'Refazer', onclick: () => store.redo() }, icon('redo', 19)));
    if (t === 'save') return (saveBtn = h('button', { class: 'tb-save', dataset: { tip: 'Gravar as edições no navegador', key: 'Ctrl+S' }, onclick: saveEdits }, icon('save', 17), h('span', null, 'Salvar edições'), h('b', { class: 'count' })));
    if (t === 'discard') return (discardBtn = h('button', { class: 'tb-btn', dataset: { tip: 'Descartar edições não salvas' }, 'aria-label': 'Descartar edições', onclick: discardEdits }, icon('close', 18)));
    const [tool, ic, label, key, color] = t;
    return h('button', { class: `tb-btn${state.tool === tool ? ' active' : ''}`, dataset: { tip: label, key }, 'aria-label': label,
      onclick: () => setTool(state.tool === tool && tool !== 'select' ? 'select' : tool) },
    icon(ic, 20), color ? h('span', { class: 'dot', style: { background: color() } }) : null);
  }));
  syncUndo();
}
const renderDock = renderToolbar;
function syncUndo() {
  if (!undoBtn) return;
  undoBtn.disabled = !store.history.length; redoBtn.disabled = !store.future.length;
  saveBtn.classList.toggle('pending', store.dirty);
  saveBtn.querySelector('.count').textContent = store.dirty && store.edits ? store.edits : '';
  discardBtn.disabled = !store.dirty;
}

/* ------------------------------------------------------------------ dicas ------------------------------------------------------------------ */

const tip = h('div', { class: 'tip' });
document.body.appendChild(tip);
document.addEventListener('mouseover', (e) => {
  const t = e.target.closest('[data-tip]');
  if (!t) { tip.classList.remove('show'); return; }
  const r = t.getBoundingClientRect();
  clear(tip, t.dataset.tip, t.dataset.key ? h('kbd', null, t.dataset.key) : null);
  tip.classList.add('show');
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let x, y;
  if (t.closest('#toolbar') || t.closest('.sv-head')) { x = r.left + r.width / 2 - tw / 2; y = r.bottom + 8; }
  else if (t.closest('#controls')) { x = r.left - tw - 10; y = r.top + r.height / 2 - th / 2; }
  else { x = r.right + 10; y = r.top + r.height / 2 - th / 2; }
  tip.style.left = `${Math.max(6, Math.min(window.innerWidth - tw - 6, x))}px`;
  tip.style.top = `${Math.max(6, y)}px`;
});
document.addEventListener('mousedown', () => tip.classList.remove('show'));

/* ------------------------------------------------------------ menu de contexto ------------------------------------------------------------ */

const ctx = document.getElementById('ctxmenu');
function showMenu(x, y, items) {
  clear(ctx, items.filter(Boolean).map((it) => {
    if (it === '-') return h('div', { class: 'sep' });
    if (typeof it === 'string') return h('div', { class: 'label' }, it);
    return h('button', { class: it.danger ? 'danger' : '', onclick: () => { hideMenu(); it.fn(); } },
      it.icon ? icon(it.icon, 16) : it.color ? h('span', { class: 'swatch', style: { background: it.color } }) : h('span', { style: { width: '16px' } }), it.label);
  }));
  ctx.hidden = false;
  const w = ctx.offsetWidth, hh = ctx.offsetHeight;
  ctx.style.left = `${Math.max(6, Math.min(x, window.innerWidth - w - 8))}px`;
  ctx.style.top = `${Math.max(6, Math.min(y, window.innerHeight - hh - 8))}px`;
}
function hideMenu() { ctx.hidden = true; }
document.addEventListener('mousedown', (e) => { if (!ctx.hidden && !e.target.closest('#ctxmenu')) hideMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); }, true);
window.addEventListener('blur', hideMenu);
map.on('movestart', hideMenu);

function itemMenu(sel, x, y) {
  const isEl = sel.type === 'el';
  const obj = isEl ? store.el(sel.id) : store.cable(sel.id);
  if (!obj) return;
  const center = isEl ? [obj.lng, obj.lat] : obj.coords[Math.floor(obj.coords.length / 2)];
  showMenu(x, y, [
    obj.name,
    { label: 'Voar até', icon: 'fly', fn: () => flyToSel(sel) },
    { label: 'Propriedades', icon: 'settings', fn: () => select_(sel) },
    isEl ? { label: 'Mover para… (clique no novo local)', icon: 'select', fn: () => startMove(obj.id) } : null,
    !isEl ? { label: 'Localizar rompimento neste cabo (OTDR)', icon: 'target', fn: () => { ana.otdrCable = obj.id; openTab('analysis'); if (!prefs.drawerOpen) setDrawer(true); } } : null,
    isEl && BOXES.includes(obj.kind) ? { label: 'Conectar cabos a esta caixa…', icon: 'link', fn: () => startConnect({ box: obj }) } : null,
    !isEl ? { label: 'Conectar este cabo a uma caixa…', icon: 'link', fn: () => startConnect({ cable: obj }) } : null,
    isEl && obj.kind === 'pop' ? { label: 'Equipamentos e conexões do POP', icon: 'pop', fn: () => openPop(obj.id, () => renderProps()) } : null,
    isEl && ['ceo', 'cto'].includes(obj.kind) ? { label: 'Diagrama de fusões', icon: 'fusion', fn: () => openSplice(obj.id, () => renderProps()) } : null,
    { label: 'Foto da rua aqui', icon: 'streetview', fn: () => openStreetView(center, obj.name) },
    { label: obj.hidden ? 'Mostrar no mapa' : 'Ocultar do mapa', icon: 'eye', fn: () => { obj.hidden = !obj.hidden; if (obj.hidden && state.sel?.id === obj.id) state.sel = null; store.changed(); } },
    isEl ? { label: 'Copiar coordenadas', icon: 'copy', fn: () => copyText(`${obj.lat.toFixed(6)}, ${obj.lng.toFixed(6)}`) } : null,
    '-',
    { label: 'Excluir', icon: 'trash', danger: true, fn: () => { state.sel = sel; deleteSelection(); } },
  ]);
}

function helpTab() {
  return [
    h('div', { class: 'hint' },
      h('p', null, h('b', null, 'Navegar como no Google Earth'), ' — arraste para mover, roda do mouse para zoom, ', h('b', null, 'botão direito + arrastar'), ' (ou Ctrl + arrastar) para girar e inclinar. A bússola volta o norte para cima; o botão 3D alterna a inclinação.'),
      h('p', null, h('b', null, 'Botão direito'), ' em qualquer lugar abre o menu: adicionar POP/CEO/CTO/poste ali, lançar cabo, medir, foto da rua, copiar coordenadas.'),
      h('p', null, h('b', null, 'Vários projetos'), ' — cada KML/KMZ aberto vira uma pasta própria em Projetos, todos visíveis juntos. O projeto marcado com ★ (ativo) recebe os itens novos; botão direito na pasta para tornar ativo, renomear, exportar ou fechar.'),
      h('p', null, h('b', null, 'Mover itens'), ' — com Selecionar (V), arraste qualquer pino, caixa ou poste; Esc cancela. Ou botão direito → "Mover para…".'),
      h('p', null, h('b', null, 'Projetos'), ' mostra a rede em pastas, como os "Locais" do Google Earth: marque/desmarque para mostrar ou ocultar, ', h('b', null, 'duplo clique'), ' para voar até o item, botão direito para mais opções.'),
      h('p', null, h('b', null, 'Bonequinho amarelo'), ' (canto inferior direito): arraste até uma rua para ver a foto.')),
    h('h4', null, 'Montar a rede'),
    h('div', { class: 'hint' },
      h('p', null, '1. ', h('b', null, 'POP/OLT'), ' (P) — posicione o ponto de presença.'),
      h('p', null, '2. ', h('b', null, 'Lançar cabo'), ' (K) — clique de poste em poste; encaixa em postes e caixas; sem poste, cria um. Duplo clique ou Enter conclui; botão direito desfaz o último ponto.'),
      h('p', null, '3. ', h('b', null, 'CEO/CTO'), ' (E/C) — clique sobre um poste para instalar a caixa nele.'),
      h('p', null, '4. ', h('b', null, 'Fusões'), ' — botão direito na caixa → Diagrama de fusões.'),
      h('p', null, '5. ', h('b', null, 'Drop'), ' (D) — da CTO até a casa do cliente.')),
    h('h4', null, 'Atalhos'),
    ...[['V', 'Selecionar / mover'], ['K', 'Cabo'], ['D', 'Drop'], ['P E C O R L M', 'POP, CEO, CTO, Poste, Reserva, Cliente, Marcador'], ['N', 'Medir'], ['S', 'Foto da rua'], ['Del', 'Excluir seleção'], ['Ctrl+Z / Ctrl+Y', 'Desfazer / refazer'], ['Esc', 'Sair da ferramenta / fechar']]
      .map(([k, d]) => h('div', { class: 'stat' }, h('span', null, d), h('b', null, k))),
  ];
}

function check(label, value, onchange, color, count) {
  return h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value, onchange: (e) => onchange(e.target.checked) }),
    color ? h('span', { class: 'swatch', style: { background: color } }) : null, label, count != null ? h('small', { class: 'muted' }, count) : null);
}

const toggleIn = (arr, key, on) => { const st = new Set(prefs[arr]); on ? st.delete(key) : st.add(key); prefs[arr] = [...st]; savePrefs(); refreshMap(); renderTabSoon(); };

function stylePanel() {
  const exag = h('input', { type: 'range', min: 1, max: 3, step: 0.1, value: prefs.exaggeration, oninput: (e) => { prefs.exaggeration = Number(e.target.value); savePrefs(); applyTerrain(); } });
  const scale = h('input', { type: 'range', min: 1, max: 8, step: 0.5, value: prefs.scale3d, oninput: (e) => { prefs.scale3d = Number(e.target.value); savePrefs(); refreshMap(); } });
  const card = (mode, cls, label) => h('button', { class: `style-card${prefs.baseMode === mode ? ' active' : ''}`, onclick: () => applyBaseMode(mode) }, h('span', { class: `thumb ${cls}` }), h('span', null, label));
  return [
    h('h4', null, 'Estilo do mapa'),
    h('div', { class: 'styles' }, card('map', 'map', 'Mapa'), card('sat', 'sat', 'Satélite'), card('real', 'real', 'Realista 3D')),
    h('h4', null, 'Mostrar no mapa'),
    check('Prédios 3D', prefs.buildings, (v2) => { prefs.buildings = v2; savePrefs(); applyBuildings(); }),
    check('Relevo 3D (Serra do Mar) — mais pesado', prefs.terrain, (v2) => { prefs.terrain = v2; savePrefs(); applyTerrain(); renderTab(); }),
    prefs.terrain ? field('Exagero do relevo', exag) : null,
    check('Nomes de ruas e bairros', prefs.labels, (v2) => { prefs.labels = v2; savePrefs(); applyLabels(); }),
    check('Limite do município (IBGE)', prefs.boundary, (v2) => { prefs.boundary = v2; savePrefs(); map.setLayoutProperty('boundary-line', 'visibility', v2 ? 'visible' : 'none'); }),
    check('Ruas com fotos (verde) ao usar a foto da rua', prefs.mlyCoverage, (v2) => { if (v2 && !mapillaryToken()) toast('Cadastre o token gratuito do Mapillary em Ajustes.', 'warn'); setMlyCoverage(v2); }, '#05cb63'),
    h('h4', null, 'Rede'),
    field('Tamanho dos objetos 3D (postes, caixas, cabos)', scale),
    h('h4', null, 'Ícones por tipo'),
    ...['pop', 'ceo', 'cto', 'reserva', 'cliente', 'marcador'].map((k) => {
      const p = store.project;
      const cur = p.kindIcons?.[k] || DEFAULT_KIND_ICON[k];
      return h('div', { class: 'row', style: { marginBottom: '6px', flexWrap: 'nowrap' } },
        iconPreviewImg(cur, k, KINDS[k].color),
        h('span', { style: { flex: 1, minWidth: 0 } }, KINDS[k].label),
        h('button', { class: 'btn xs', onclick: () => pickIcon(k, cur, (id) => { store.checkpoint(); p.kindIcons = { ...(p.kindIcons || {}), [k]: id }; store.changed(); renderTab(); }) }, 'Trocar'),
        p.kindIcons?.[k] ? h('button', { class: 'btn xs', title: 'Voltar ao padrão', onclick: () => { store.checkpoint(); delete p.kindIcons[k]; store.changed(); renderTab(); } }, '↺') : null);
    }),
    h('button', { class: 'btn block', style: { marginTop: '6px' }, onclick: useKmzIcons }, 'Usar os ícones que vieram no KMZ (IXC)'),
    h('button', { class: 'btn block', style: { marginTop: '6px' }, onclick: () => {
      store.checkpoint();
      const n = KIND_ORDER.reduce((t, k) => t + resetKindIcon(store.project, k), 0);
      store.changed(); renderTab();
      toast(n ? 'Todos os itens voltaram aos ícones padrão (miniaturas 3D).' : 'Todos os itens já usam os ícones padrão.');
    } }, 'Voltar todos os itens aos ícones padrão'),
  ];
}

function layersPanel() {
  const p = store.project;
  return [
    h('h4', null, '3D montado com as fotos de rua'),
    h('div', { class: 'hint' },
      h('p', null, 'Une as reconstruções 3D (fotogrametria) que o Mapillary calcula a partir das fotos de rua e desenha a nuvem de pontos no mapa, junto com a rede.'),
      h('button', { class: 'btn primary block', disabled: photo3d.busy, onclick: () => buildPhoto3D() }, icon('cube', 17), photo3d.busy ? 'Montando…' : 'Montar 3D da área visível'),
      h('p', { id: 'photo3d-status', class: 'muted', style: { marginTop: '8px' } }, photo3d.status || ''),
      photo3d.clouds.length ? h('div', null,
        check('Mostrar o 3D das fotos', prefs.photo3dVisible, (v2) => { prefs.photo3dVisible = v2; savePrefs(); drawPhoto3D(); }),
        field('Tamanho dos pontos (metros)', h('input', { type: 'range', min: 0.1, max: 1.5, step: 0.05, value: prefs.photo3dSize, oninput: (e) => { prefs.photo3dSize = Number(e.target.value); savePrefs(); drawPhoto3D(); } })),
        h('button', { class: 'btn xs', onclick: clearPhoto3D }, 'Limpar')) : null),
    h('h4', null, 'Modelos 3D próprios (drone / WebODM)'),
    ...allModels().map((m) => h('div', { class: 'row' },
      check(h('span', { style: { flex: 1 } }, m.name), !(prefs.hiddenModels || []).includes(m.url), (on) => {
        const hs = new Set(prefs.hiddenModels || []); on ? hs.delete(m.url) : hs.add(m.url); prefs.hiddenModels = [...hs]; savePrefs(); drawModels();
      }, '#9b00ff'),
      m.shared ? h('small', { class: 'muted' }, 'servidor') : h('button', { class: 'btn xs', title: 'Remover', onclick: () => { prefs.models = prefs.models.filter((x) => x.url !== m.url); savePrefs(); drawModels(); renderTab(); } }, '✕'))),
    (() => {
      const url = h('input', { type: 'text', placeholder: 'modelos/centro/tileset.json' });
      return h('div', null,
        field('Endereço do tileset (3D Tiles)', url, 'Pasta exportada do WebODM em /opt/mapaprov/public/modelos/ no servidor.'),
        h('button', { class: 'btn xs', onclick: () => {
          const u = url.value.trim();
          if (!u) return;
          prefs.models = [...(prefs.models || []), { name: u.split('/').slice(-2, -1)[0] || u, url: u }];
          savePrefs(); drawModels(); renderTab();
        } }, '+ Adicionar modelo'));
    })(),
    ...extLayersSection(),
    h('h4', null, 'Dados da cidade'),
    h('button', { class: 'btn block', style: { marginBottom: '8px' }, onclick: importPoints }, '+ Importar postes/pontos (CSV, GeoJSON, Shapefile)'),
    h('div', { class: 'btn-grid' },
      h('button', { class: 'btn', onclick: loadMapillaryPoles }, 'Postes (fotos)'),
      h('button', { class: 'btn', onclick: loadOsmPoles }, 'Postes (OSM)'),
      h('button', { class: 'btn', style: { gridColumn: '1 / -1' }, onclick: loadBairros }, 'Bairros de Cubatão')),
    h('div', { id: 'bairros' }),
    h('h4', null, 'Referências e plantas'),
    ...p.overlays.map(overlayRow),
    h('div', { class: 'btn-grid' },
      h('button', { class: 'btn', onclick: importReference }, '+ KML/GeoJSON'),
      h('button', { class: 'btn', onclick: addOverlay }, '+ Imagem de planta')),
    p.refs.length ? h('p', { class: 'muted' }, 'As referências aparecem também em Projetos, onde podem ser ocultadas.') : null,
  ];
}

function settingsPanel() {
  const keyInp = h('input', { type: 'password', placeholder: siteConfig.googleMapsKey ? 'definida no servidor (config.json)' : 'AIza…', value: prefs.googleKey, autocomplete: 'off' });
  const mlyInp = h('input', { type: 'password', placeholder: siteConfig.mapillaryToken ? 'definido no servidor (config.json)' : 'MLY|…', value: prefs.mapillaryToken, autocomplete: 'off' });
  const zRange = h('input', { type: 'range', min: -30, max: 30, step: 0.5, value: prefs.googleZ, oninput: (e) => { prefs.googleZ = Number(e.target.value); zLabel.textContent = `${prefs.googleZ} m`; savePrefs(); refreshMap(); } });
  const zLabel = h('b', null, `${prefs.googleZ} m`);
  return [
    h('h4', null, 'Chaves de API'),
    field('Mapillary (grátis)', mlyInp, siteConfig.mapillaryToken ? 'Já configurado no servidor para toda a equipe.' : 'Token "Client Token" de mapillary.com/dashboard/developers.'),
    h('details', null, h('summary', { class: 'muted' }, 'Google (opcional, exige cartão)'),
      field('Chave Google Maps Platform', keyInp, '"Map Tiles API" (3D fotorrealista) e "Maps Embed API" (Street View embutido).'),
      check('Prédios fotorrealistas do Google em 3D', prefs.google3d, (v2) => {
        if (v2 && !googleKey()) { toast('Salve a chave do Google primeiro.', 'warn'); renderTab(); return; }
        prefs.google3d = v2; savePrefs(); applyGoogleMode(); renderTab();
      }),
      prefs.google3d ? field('Altura da rede sobre o modelo do Google', h('div', { class: 'row' }, zRange, zLabel)) : null),
    h('button', { class: 'btn primary block', style: { marginTop: '10px' }, onclick: () => {
      prefs.googleKey = keyInp.value.trim(); prefs.mapillaryToken = mlyInp.value.trim(); savePrefs();
      if (googleActive()) { disableGoogle3D(map); prefs.google3d = !!googleKey(); applyGoogleMode(); }
      if (mapillaryToken() && prefs.mlyCoverage) addMapillaryCoverage();
      toast('Chaves salvas neste navegador.');
      renderTab();
    } }, 'Salvar chaves'),
  ];
}

function coordsOf(f) {
  const g = f.geometry;
  if (!g) return [];
  if (g.type === 'Point') return [g.coordinates];
  if (g.type === 'LineString' || g.type === 'MultiPoint') return g.coordinates;
  if (g.type === 'Polygon' || g.type === 'MultiLineString') return g.coordinates.flat();
  if (g.type === 'MultiPolygon') return g.coordinates.flat(2);
  return [];
}

/* --------------------------------------------------------- plantas sobrepostas --------------------------------------------------------- */

function addOverlayLayer(o) {
  if (map.getSource(`ov-${o.id}`)) return;
  map.addSource(`ov-${o.id}`, { type: 'image', url: o.url, coordinates: o.coords });
  map.addLayer({ id: `ov-${o.id}`, type: 'raster', source: `ov-${o.id}`, paint: { 'raster-opacity': o.opacity ?? 0.6 }, layout: { visibility: o.visible === false ? 'none' : 'visible' } }, 'refs-fill');
}

function removeOverlayLayer(o) {
  if (map.getLayer(`ov-${o.id}`)) map.removeLayer(`ov-${o.id}`);
  if (map.getSource(`ov-${o.id}`)) map.removeSource(`ov-${o.id}`);
}

function viewCorners(shrink = 0.2) {
  const c = map.getCanvas();
  const W = c.clientWidth, H = c.clientHeight;
  const x0 = W * shrink, x1 = W * (1 - shrink), y0 = H * shrink, y1 = H * (1 - shrink);
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((q) => map.unproject(q).toArray());
}

async function addOverlay() {
  const file = await pickFile('image/png,image/jpeg,image/webp');
  if (!file) return;
  const url = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(file); });
  map.easeTo({ pitch: 0, bearing: 0 });
  map.once('moveend', () => {
    store.checkpoint();
    const o = { id: uid('o'), name: file.name, url, coords: viewCorners(), opacity: 0.6, visible: true };
    store.project.overlays.push(o);
    addOverlayLayer(o);
    store.changed();
    state.overlayEdit = o.id;
    refreshHandles();
    toast('Arraste os 4 cantos brancos para alinhar a planta às ruas. Clique em "ok" quando terminar.', 'info', 7000);
    renderTab();
  });
}

function overlayRow(o) {
  const editing = state.overlayEdit === o.id;
  return h('div', { class: 'hint', style: { marginBottom: '6px' } },
    h('div', { class: 'row' }, check(o.name, o.visible !== false, (on) => { o.visible = on; map.setLayoutProperty(`ov-${o.id}`, 'visibility', on ? 'visible' : 'none'); store.changed(); })),
    field('Opacidade', h('input', { type: 'range', min: 0.1, max: 1, step: 0.05, value: o.opacity ?? 0.6, oninput: (e) => { o.opacity = Number(e.target.value); map.setPaintProperty(`ov-${o.id}`, 'raster-opacity', o.opacity); }, onchange: () => store.changed() })),
    h('div', { class: 'row' },
      h('button', { class: `btn xs${editing ? ' active' : ''}`, onclick: () => { if (state.tool !== 'select') setTool('select'); state.overlayEdit = editing ? null : o.id; select_(null); refreshHandles(); renderTab(); } }, editing ? 'ok' : 'ajustar cantos'),
      h('button', { class: 'btn xs', onclick: () => { store.checkpoint(); o.coords = viewCorners(); map.getSource(`ov-${o.id}`).setCoordinates(o.coords); store.changed(); } }, 'trazer para a tela'),
      h('button', { class: 'btn xs', onclick: () => { store.checkpoint(); removeOverlayLayer(o); store.project.overlays = store.project.overlays.filter((x) => x !== o); state.overlayEdit = null; store.changed(); } }, 'remover')));
}

/* -------------------------------------------------------------- OSM ------------------------------------------------------------------ */

async function overpass(q) {
  const r = await fetch(SOURCES.overpass, { method: 'POST', body: new URLSearchParams({ data: q }) });
  if (!r.ok) throw new Error(`Overpass ${r.status}`);
  return r.json();
}

async function loadOsmPoles() {
  if (map.getZoom() < 15) { toast('Aproxime o mapa (zoom 15+) para importar os postes de uma área.', 'warn'); return; }
  const b = map.getBounds();
  toast('Buscando postes no OpenStreetMap…');
  try {
    const j = await overpass(`[out:json][timeout:25];(node["power"="pole"](${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()});node["man_made"="utility_pole"](${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}););out;`);
    const existing = store.project.elements.filter((e) => e.kind === 'poste');
    store.checkpoint();
    let n = 0;
    for (const el of j.elements || []) {
      const pos = [el.lon, el.lat];
      if (existing.some((e) => dist([e.lng, e.lat], pos) < 1.5)) continue;
      const e = makeElement('poste', pos);
      e.props.numero = el.tags?.ref || '';
      e.props.proprietario = el.tags?.operator || e.props.proprietario;
      e.props.osm = el.id;
      n++;
    }
    store.changed();
    toast(n ? `${n} postes importados do OpenStreetMap.` : 'Nenhum poste novo mapeado no OSM nesta área — desenhe-os com a ferramenta Poste.', n ? 'info' : 'warn', 6000);
  } catch (err) {
    toast(`Falha ao consultar o OpenStreetMap: ${err.message}`, 'error');
  }
}

// postes reconhecidos automaticamente nas fotos de rua do Mapillary
async function loadMapillaryPoles() {
  const tok = mapillaryToken();
  if (!tok) { toast('Cadastre o token do Mapillary em Camadas → Chaves de API.', 'warn'); return; }
  if (map.getZoom() < 15.5) { toast('Aproxime o mapa (zoom 15,5+) para buscar os postes de uma área.', 'warn'); return; }
  const b = map.getBounds();
  toast('Buscando postes detectados pelo Mapillary…');
  try {
    const url = `${SOURCES.mapillary}?access_token=${encodeURIComponent(tok)}&fields=id,object_value,geometry,last_seen_at&object_values=object--support--utility-pole,object--support--pole&bbox=${[b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((x) => x.toFixed(6)).join(',')}&limit=2000`;
    const r = await fetch(url);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
    const existing = store.project.elements.filter((e) => e.kind === 'poste');
    store.checkpoint();
    let n = 0;
    for (const f of j.data || []) {
      const pos = f.geometry?.coordinates;
      if (!pos || existing.some((e) => dist([e.lng, e.lat], pos) < 3)) continue;
      const e = makeElement('poste', pos);
      e.props.mapillary = f.id;
      e.props.obs = `Detectado pelo Mapillary${f.last_seen_at ? ` (visto em ${new Date(f.last_seen_at).toLocaleDateString('pt-BR')})` : ''}`;
      existing.push(e);
      n++;
    }
    store.changed();
    toast(n ? `${n} postes reais importados do Mapillary.` : 'Nenhum poste novo detectado nesta área (o Mapillary pode não ter fotos aqui).', n ? 'info' : 'warn', 7000);
  } catch (err) {
    toast(`Falha ao consultar o Mapillary: ${err.message}`, 'error', 7000);
  }
}

async function loadBairros() {
  const box = document.getElementById('bairros');
  clear(box, h('p', { class: 'muted' }, 'Carregando…'));
  try {
    const j = await overpass(`[out:json][timeout:25];area["name"="${CITY.name}"]["admin_level"="8"]->.a;(node["place"~"suburb|neighbourhood|quarter|village|hamlet"](area.a);way["place"~"suburb|neighbourhood|quarter"](area.a);relation["place"~"suburb|neighbourhood"](area.a););out center;`);
    const items = (j.elements || []).map((e) => ({ name: e.tags?.name, lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon })).filter((x) => x.name && x.lat)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    const seen = new Set();
    clear(box, items.filter((x) => !seen.has(x.name) && seen.add(x.name)).map((x) =>
      h('button', { class: 'list-item', onclick: () => map.flyTo({ center: [x.lng, x.lat], zoom: 16.5, pitch: 60 }) }, '📍 ', x.name)));
    if (!items.length) clear(box, h('p', { class: 'muted' }, 'Nenhum bairro retornado.'));
  } catch (err) {
    clear(box, h('p', { class: 'muted' }, `Falha: ${err.message}`));
  }
}

/* ------------------------------------------------- projetos (árvore como os "Locais" do Google Earth) ------------------------------------------------- */

const treeOpen = new Set(prefs.treeOpen || ['net', 'k:pop', 'k:ceo', 'k:cto', 'cables', 'refs']);
let treeFilter = '';
const treeLimit = {};
// abertas por padrão: cada projeto e as pastas de POP, CEO e CTO (o resto começa recolhido)
const defaultOpen = (id) => id.startsWith('g:') || /:k:(pop|ceo|cto)$/.test(id);
const isOpen = (id) => treeOpen.has(id) || (defaultOpen(id) && !treeOpen.has(`closed:${id}`));
function toggleOpen(id) {
  const closing = isOpen(id);
  if (closing) { treeOpen.delete(id); treeOpen.add(`closed:${id}`); } else { treeOpen.add(id); treeOpen.delete(`closed:${id}`); }
  prefs.treeOpen = [...treeOpen]; savePrefs();
  renderTab();
}

function treeRow({ id, depth, label, color, iconName, cable, count, checked, indeterminate, onCheck, folder, children, sel, onClick, onDbl, onCtx }) {
  const open = folder && (isOpen(id) || !!treeFilter.trim());
  const cb = h('input', { type: 'checkbox', checked: !!checked, onchange: (e) => onCheck?.(e.target.checked), 'aria-label': `Mostrar ${label}` });
  if (indeterminate) cb.indeterminate = true;
  const row = h('div', { class: `tree-row${folder ? ' folder' : ''}${sel ? ' sel' : ''}`, style: `--d:${depth}`,
    oncontextmenu: onCtx ? (e) => { e.preventDefault(); onCtx(e); } : null },
  h('button', { class: `caret${folder ? (open ? ' open' : '') : ' none'}`, onclick: () => folder && toggleOpen(id), 'aria-label': open ? 'Recolher' : 'Expandir', tabindex: folder ? 0 : -1 }, icon('chevronRight', 14)),
  cb,
  cable ? cableIcon(cable, 16) : color ? h('span', { class: 'swatch', style: { background: color } }) : iconName ? icon(iconName, 16) : null,
  h('span', { class: 'name', title: label, onclick: onClick || (folder ? () => toggleOpen(id) : null), ondblclick: onDbl }, label),
  count != null ? h('small', null, count) : null);
  return open && children ? [row, ...children()] : [row];
}

function groupMenu(g, x, y) {
  const p = store.project;
  const items = () => [...p.elements.filter((e) => e.pid === g.id).map((e) => [e.lng, e.lat]), ...p.cables.filter((c) => c.pid === g.id).flatMap((c) => c.coords)];
  showMenu(x, y, [
    g.name,
    { label: 'Voar até o projeto', icon: 'fly', fn: () => fit(items()) },
    g.id !== p.activeGroup ? { label: 'Tornar ativo (itens novos vão para ele)', icon: 'select', fn: () => { p.activeGroup = g.id; store.changed(); } } : null,
    { label: 'Renomear', icon: 'settings', fn: () => { const n = prompt('Nome do projeto', g.name); if (n && n.trim()) { store.checkpoint(); g.name = n.trim(); store.changed(); } } },
    { label: 'Exportar KMZ deste projeto', icon: 'copy', fn: () => exportKml('kmz', g.id) },
    { label: g.visible === false ? 'Mostrar no mapa' : 'Ocultar do mapa', icon: 'eye', fn: () => { g.visible = g.visible === false; store.changed(); } },
    '-',
    { label: 'Fechar projeto (remove do mapa)', icon: 'trash', danger: true, fn: () => {
      if (!confirm(`Fechar o projeto "${g.name}"? Os itens dele saem do mapa (dá para desfazer com Ctrl+Z).`)) return;
      store.checkpoint(); store.removeGroup(g.id); state.sel = null; store.changed();
    } },
  ]);
}

function easeIfOff(sel) {
  const c = sel.type === 'el' ? (() => { const e = store.el(sel.id); return e && [e.lng, e.lat]; })() : store.cable(sel.id)?.coords[0];
  if (!c) return;
  const pt = map.project(c), cv = map.getCanvas();
  if (pt.x < 0 || pt.y < 0 || pt.x > cv.clientWidth || pt.y > cv.clientHeight) map.easeTo({ center: c, duration: 700 });
}

function itemRows(list, depth, groupId, describe) {
  const lim = treeLimit[groupId] || 200;
  const rows = list.slice(0, lim).flatMap((o) => {
    const d = describe(o);
    return treeRow({ id: o.id, depth, label: d.label, color: d.color, cable: d.cable, checked: !o.hidden,
      onCheck: (on) => { o.hidden = !on; store.changed(); },
      sel: state.sel?.id === o.id,
      onClick: () => { select_(d.sel); easeIfOff(d.sel); },
      onDbl: () => flyToSel(d.sel),
      onCtx: (e) => { select_(d.sel); itemMenu(d.sel, e.clientX, e.clientY); } });
  });
  if (list.length > lim) {
    rows.push(h('div', { class: 'tree-more', style: `--d:${depth}` },
      h('button', { class: 'btn xs', onclick: () => { treeLimit[groupId] = lim + 500; renderTab(); } }, `mostrar mais (${list.length - lim} restantes)`)));
  }
  return rows;
}

function placesPanel() {
  const p = store.project;
  const q = treeFilter.trim().toLowerCase();
  const match = (s) => !q || String(s).toLowerCase().includes(q);
  const filterInp = h('input', { type: 'search', placeholder: 'Filtrar itens do projeto…', value: treeFilter, style: 'width:100%;margin-bottom:8px',
    oninput: (e) => { treeFilter = e.target.value; const pos = e.target.selectionStart; renderTab(); const n = panelBody.querySelector('input[type=search]'); n?.focus(); n?.setSelectionRange(pos, pos); } });

  // um projeto por pasta (como vários KMZ abertos no Google Earth); tipos e cabos dentro de cada um
  const kindRows = (depth, gid) => KIND_ORDER.flatMap((k) => {
    const all = p.elements.filter((e) => e.kind === k && e.pid === gid);
    const els = all.filter((e) => match(`${e.name} ${e.props.numero || ''}`));
    if (!all.length || (q && !els.length)) return [];
    return treeRow({ id: `${gid}:k:${k}`, depth, folder: true, label: KINDS[k].label, color: KINDS[k].color, count: els.length,
      checked: !prefs.hiddenKinds.includes(k), onCheck: (on) => toggleIn('hiddenKinds', k, on),
      children: () => itemRows(els, depth + 1, `${gid}:k:${k}`, (e) => ({ label: e.kind === 'cto' ? `${e.name}  ·  ${ctoUsage(p, e).usadas}/${e.props.portas}${e.props.pon ? `  ·  ${/^pon/i.test(e.props.pon) ? e.props.pon : `PON ${e.props.pon}`}` : ''}` : e.name, color: e.props.cor ? elColor(e) : null, sel: { type: 'el', id: e.id } })) });
  });
  const cableRows = (depth, gid) => Object.entries(CABLE_TYPES).flatMap(([t, d]) => {
    const all = p.cables.filter((c) => c.props.tipo === t && c.pid === gid);
    const cs = all.filter((c) => match(c.name));
    if (!all.length || (q && !cs.length)) return [];
    return treeRow({ id: `${gid}:c:${t}`, depth, folder: true, label: d.label, color: d.color, count: cs.length,
      checked: !prefs.hiddenCables.includes(t), onCheck: (on) => toggleIn('hiddenCables', t, on),
      children: () => itemRows(cs, depth + 1, `${gid}:c:${t}`, (c) => ({ label: `${c.name}  ·  ${c.props.fibras} FO  ·  ${fmtM(lineLength(c.coords))}`, cable: c, sel: { type: 'cable', id: c.id } })) });
  });
  const cablesVisible = Object.keys(CABLE_TYPES).filter((t) => !prefs.hiddenCables.includes(t)).length;
  const multi = p.groups.length > 1;

  const tree = p.groups.flatMap((g) => {
    const nEl = p.elements.filter((e) => e.pid === g.id).length;
    const gCables = p.cables.filter((c) => c.pid === g.id);
    const active = g.id === p.activeGroup;
    return treeRow({ id: `g:${g.id}`, depth: 0, folder: true, label: multi && active ? `${g.name}  ★` : g.name, iconName: 'folder', count: nEl + gCables.length,
      checked: g.visible !== false,
      onCheck: (on) => { g.visible = on; store.changed(); },
      onDbl: () => fit([...p.elements.filter((e) => e.pid === g.id).map((e) => [e.lng, e.lat]), ...gCables.flatMap((c) => c.coords)]),
      onCtx: (e) => groupMenu(g, e.clientX, e.clientY),
      children: () => [
        ...kindRows(1, g.id),
        ...(gCables.length ? treeRow({ id: `${g.id}:cables`, depth: 1, folder: true, label: 'Cabos', iconName: 'cable', count: gCables.length,
          checked: cablesVisible === Object.keys(CABLE_TYPES).length, indeterminate: cablesVisible > 0 && cablesVisible < Object.keys(CABLE_TYPES).length,
          onCheck: (on) => { prefs.hiddenCables = on ? [] : Object.keys(CABLE_TYPES); savePrefs(); refreshMap(); renderTab(); },
          children: () => cableRows(2, g.id) }) : []),
      ] });
  });
  if (p.refs.length || p.overlays.length) {
    tree.push(...treeRow({ id: 'refs', depth: 0, folder: true, label: 'Referências e plantas', iconName: 'layers', count: p.refs.length + p.overlays.length,
      checked: p.refs.every((r) => r.visible) && p.overlays.every((o) => o.visible !== false),
      onCheck: (on) => { for (const r of p.refs) r.visible = on; for (const o of p.overlays) { o.visible = on; map.setLayoutProperty(`ov-${o.id}`, 'visibility', on ? 'visible' : 'none'); } store.changed(); },
      children: () => [
        ...p.refs.flatMap((r) => treeRow({ id: r.id, depth: 1, label: r.name, color: r.color, count: r.geojson.features.length, checked: r.visible,
          onCheck: (on) => { r.visible = on; store.changed(); }, onDbl: () => fit(r.geojson.features.flatMap(coordsOf)),
          onCtx: (e) => showMenu(e.clientX, e.clientY, [r.name, { label: 'Voar até', icon: 'fly', fn: () => fit(r.geojson.features.flatMap(coordsOf)) }, '-',
            { label: 'Remover referência', icon: 'trash', danger: true, fn: () => { store.checkpoint(); p.refs = p.refs.filter((x) => x !== r); store.changed(); } }]) })),
        ...p.overlays.flatMap((o) => treeRow({ id: o.id, depth: 1, label: o.name, iconName: 'map', checked: o.visible !== false,
          onCheck: (on) => { o.visible = on; map.setLayoutProperty(`ov-${o.id}`, 'visibility', on ? 'visible' : 'none'); store.changed(); },
          onDbl: () => fit(o.coords), onClick: () => openTab('layers') })),
      ] }));
  }
  if (allModels().length) {
    tree.push(...treeRow({ id: 'models', depth: 0, folder: true, label: 'Modelos 3D (drone)', iconName: 'cube', count: allModels().length, checked: !(prefs.hiddenModels || []).length,
      onCheck: (on) => { prefs.hiddenModels = on ? [] : allModels().map((m) => m.url); savePrefs(); drawModels(); renderTab(); },
      children: () => allModels().flatMap((m) => treeRow({ id: m.url, depth: 1, label: m.name, color: '#9b00ff', checked: !(prefs.hiddenModels || []).includes(m.url),
        onCheck: (on) => { const hs = new Set(prefs.hiddenModels || []); on ? hs.delete(m.url) : hs.add(m.url); prefs.hiddenModels = [...hs]; savePrefs(); drawModels(); } })) }));
  }
  if (photo3d.clouds.length) {
    tree.push(...treeRow({ id: 'photo3d', depth: 0, label: `3D das fotos · ${photo3d.points.toLocaleString('pt-BR')} pontos`, iconName: 'cube', checked: prefs.photo3dVisible,
      onCheck: (on) => { prefs.photo3dVisible = on; savePrefs(); drawPhoto3D(); }, onClick: () => openTab('layers') }));
  }

  return [
    h('div', { class: 'panel-actions' },
      h('button', { class: 'btn primary', onclick: () => importKml(false), title: 'Abre o arquivo como mais um projeto, junto com os que já estão abertos' }, '+ Abrir KML/KMZ'),
      h('button', { class: 'btn', onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); exportMenu(r.left, r.bottom + 4); } }, 'Exportar KMZ'),
      h('button', { class: 'btn', title: 'Mais opções', onclick: (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        showMenu(r.left, r.bottom + 4, [
          'Projeto',
          { label: 'Fechar todos e abrir um KML/KMZ', icon: 'folder', fn: () => importKml(true) },
          { label: 'Novo projeto vazio (junto com os abertos)', icon: 'folder', fn: () => { store.checkpoint(); const g = store.addGroup(); store.project.activeGroup = g.id; store.changed(); toast(`"${g.name}" criado. Os novos itens vão para ele.`); } },
          { label: 'Remover pontos e cabos duplicados', icon: 'trash', fn: dedupeProject },
          { label: 'Ligar às caixas os cabos que passam a até 5 m', icon: 'link', fn: () => connectNearby(5) },
          { label: 'Colorir caixas pela cor do cabo (PON)', icon: 'cable', fn: colorBoxesFromCables },
          { label: 'Diagnóstico de cores do último KMZ', icon: 'help', fn: () => colorReport() },
          '-',
          { label: 'Importar postes/pontos (CSV, GeoJSON, Shapefile)', icon: 'poste', fn: importPoints },
          { label: 'Exportar imagem do mapa (PNG)', icon: 'map', fn: () => exportMapImage(false) },
          { label: 'Imprimir / salvar PDF do mapa', icon: 'map', fn: () => exportMapImage(true) },
          { label: 'Atualizar só cores e PON a partir de um KMZ', icon: 'eye', fn: updateColorsFromKml },
          { label: 'Importar KML como referência', icon: 'layers', fn: importReference },
          { label: 'Exportar KML', icon: 'copy', fn: () => exportKml('kml') },
          { label: 'Exportar GeoJSON', icon: 'copy', fn: () => download(`${slug(p.name)}.geojson`, JSON.stringify(toGeoJSON(p)), 'application/geo+json') },
          '-',
          { label: 'Salvar arquivo do projeto (.json)', icon: 'copy', fn: () => download(`${slug(p.name)}.fiber3d.json`, JSON.stringify(p, null, 1), 'application/json') },
          { label: 'Abrir arquivo do projeto (.json)', icon: 'folder', fn: openProjectFile },
          '-',
          { label: 'Fechar todos os projetos', icon: 'trash', danger: true, fn: newProject },
        ]);
      } }, '…')),
    filterInp,
    h('div', { class: 'tree' }, tree),
    !p.elements.length && !p.cables.length ? h('div', { class: 'empty' }, 'Projeto vazio. Abra o KMZ exportado do IXC Fiber Docs ou use a barra de ferramentas no topo para desenhar.') : null,
    h('h4', null, multi ? 'Projeto ativo (recebe os itens novos)' : 'Nome do projeto'),
    multi ? select(p.groups.map((g) => [g.id, g.name]), p.activeGroup, (v) => { p.activeGroup = v; store.changed(); }) : null,
    h('div', { style: { marginTop: '6px' } }, bindInput(store.active, 'name')),
    h('details', { style: { marginTop: '14px' } }, h('summary', { class: 'muted' }, 'Integração com o IXC Fiber Docs'),
      h('div', { class: 'hint', style: { marginTop: '8px' } },
        h('p', null, h('b', null, 'Trazer do IXC: '), 'no IXC abra ', h('b', null, 'Fiber Docs'), ', escolha o projeto e exporte em KML/KMZ. Depois use “+ Abrir KML/KMZ”.'),
        h('p', null, 'Os itens são reconhecidos pelo nome e pela pasta (CTO, CEO, POP/OLT, poste, reserva, cliente, drop, backbone, “12FO”…). Vértices de cabo a até 3 m de um elemento são ligados a ele.'),
        h('p', null, h('b', null, 'Levar para o IXC: '), '“Exportar KMZ” e importe no Fiber Docs (ou abra no Google Earth).'))),
  ];
}

const slug = (s) => (s || 'projeto').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '').toLowerCase();

async function importKml(replace) {
  const file = await pickFile('.kml,.kmz,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz');
  if (!file) return;
  try {
    const arc = await readKmlArchive(file);
    const r = parseKml(arc.text);
    const unresolved = await resolveIconColors(r.elements, arc.zip, arc.base);
    noteColors(r, unresolved);
    if (!r.elements.length && !r.cables.length && !r.refFeatures.length) { toast('Nenhum elemento encontrado no arquivo.', 'warn'); return; }
    store.checkpoint();
    const fname = file.name.replace(/\.(kmz|kml)$/i, '');
    let p = store.project, g;
    if (replace) {
      p = { ...emptyProject(fname), overlays: store.project.overlays };
      g = p.groups[0];
    } else {
      // primeiro arquivo aberto num projeto vazio: usa a pasta vazia em vez de criar outra
      const empty = p.groups.find((x) => !p.elements.some((e) => e.pid === x.id) && !p.cables.some((c) => c.pid === x.id));
      g = empty && p.groups.length === 1 ? empty : { id: uid('g'), name: fname, visible: true };
      if (g === empty) g.name = fname;
    }
    // o que já está aberto (mesmo tipo e nome no mesmo lugar / mesmo traçado) não é duplicado: só recebe cor e PON
    const keyEl = (e) => `${e.kind}|${(e.name || '').trim().toLowerCase()}|${e.lng.toFixed(5)}|${e.lat.toFixed(5)}`;
    const existing = new Map(p.elements.map((e) => [keyEl(e), e]));
    const remap = new Map();
    let dupEl = 0;
    const newEls = [];
    for (const e of r.elements) {
      const old = existing.get(keyEl(e));
      if (old) {
        dupEl++; remap.set(e.id, old.id);
        if (e.props.cor) old.props.cor = e.props.cor;
        if (e.props.pon) old.props.pon = e.props.pon;
      } else { e.pid = g.id; newEls.push(e); }
    }
    for (const c of r.cables) c.nodes = c.nodes.map((n) => remap.get(n) || n);
    const keyCab = (c) => c.coords.map(([x, y]) => `${x.toFixed(6)},${y.toFixed(6)}`).join(';');
    const cabKeys = new Set(p.cables.map(keyCab));
    const newCabs = r.cables.filter((c) => !cabKeys.has(keyCab(c)));
    const dupCab = r.cables.length - newCabs.length;
    for (const c of newCabs) c.pid = g.id;
    // áreas de referência do mesmo arquivo já abertas não são repetidas
    const refName = `${file.name} · áreas`;
    if (p.refs.some((x) => x.name === refName)) r.refFeatures = [];
    if (!newEls.length && !newCabs.length && !r.refFeatures.length) {
      store.changed();
      toast('Esse arquivo já está aberto: nada novo para adicionar (cores e PON foram atualizadas).', 'warn', 7000);
      return;
    }
    if (!replace && (newEls.length || newCabs.length) && !p.groups.includes(g)) p.groups.push(g);
    if (newEls.length || newCabs.length) p.activeGroup = g.id;
    p.elements.push(...newEls);
    // liga também aos elementos já existentes
    snapCables(newCabs, p.elements, 3);
    p.cables.push(...newCabs);
    if (r.refFeatures.length) p.refs.push({ id: uid('r'), name: `${file.name} · áreas`, color: '#a78bfa', visible: true, geojson: { type: 'FeatureCollection', features: r.refFeatures } });
    if (replace) store.project = p;
    store.changed();
    const all = [...r.elements.map((e) => [e.lng, e.lat]), ...r.cables.flatMap((c) => c.coords), ...r.refFeatures.flatMap(coordsOf)];
    fit(all);
    const linked = newCabs.reduce((t, c) => t + c.nodes.filter(Boolean).length, 0);
    const byKind = KIND_ORDER.map((k) => [k, newEls.filter((e) => e.kind === k).length]).filter(([, n]) => n).map(([k, n]) => `${n} ${KINDS[k].short}`).join(', ');
    if (dupEl || dupCab) toast(`${g.name}: ${byKind || '0 pontos'} · ${newCabs.length} cabos novos. ${dupEl + dupCab} itens já existiam e não foram duplicados.`, 'info', 9000);
    else toast(`Projeto "${g.name}" aberto: ${byKind || '0 pontos'} · ${newCabs.length} cabos (${linked} ligações)${r.refFeatures.length ? ` · ${r.refFeatures.length} áreas` : ''}.`, 'info', 8000);
  } catch (err) {
    toast(`Não foi possível importar: ${err.message}`, 'error', 7000);
  }
}

// avisa quando pontos do KMZ ficaram sem a cor original e mostra o trecho do KML para diagnóstico
let lastColors = null;
function noteColors(r, unresolved, open = false) {
  lastColors = { r, unresolved };
  const sem = r.elements.filter((e) => e.kind !== 'poste' && !e.props.cor).length;
  if (open) { if (sem) setTimeout(() => colorReport(r, unresolved), 400); return; }
  if (sem && unresolved?.size) setTimeout(() => toast(`${sem} pontos ficaram sem a cor do KMZ. Veja Projetos → … → Diagnóstico de cores.`, 'warn', 8000), 2500);
}
function colorReport(r = lastColors?.r, unresolved = lastColors?.unresolved) {
  if (!r) { toast('Abra um KML/KMZ primeiro.', 'warn'); return; }
  const pts = r.elements.filter((e) => e.kind !== 'poste');
  const sem = pts.filter((e) => !e.props.cor);
  if (!sem.length) { toast('Todos os pontos do último arquivo têm cor.'); return; }
  const sample = (r.samples || []).join('\n\n');
  const pre = h('pre', { style: 'white-space:pre-wrap;max-height:240px;overflow:auto;background:var(--bg);padding:10px;border-radius:8px;font-size:11.5px' }, sample || '(sem amostra)');
  modal('Cores do KMZ', h('div', null,
    h('p', null, h('b', null, `${sem.length} de ${pts.length}`), ' pontos ficaram sem a cor do KMZ e aparecem com a cor padrão do tipo.'),
    unresolved?.size ? h('div', null, h('p', { class: 'muted' }, 'Ícones cuja cor não foi reconhecida:'),
      h('ul', { style: 'font-size:12px;word-break:break-all' }, [...unresolved].slice(0, 8).map(([href, n]) => h('li', null, `${href}  (${n})`)))) : null,
    h('p', { class: 'muted' }, 'Copie o trecho abaixo e envie para ajustarmos a leitura das cores do seu KMZ:'),
    pre,
    h('div', { class: 'row', style: { marginTop: '10px' } },
      h('button', { class: 'btn primary', onclick: () => copyText(sample) }, icon('copy', 16), 'Copiar trecho do KML'))));
}

/* ----------------------------------------------------------- seletor de ícones ----------------------------------------------------------- */

function ixcIconUrls() {
  const base = `https://${ixcHost()}/images/`;
  const known = new Set([`${base}caixa-emenda.png`, `${base}caixa-atendimento.png`]);
  for (const e of store.project.elements) if (e.props.kmlIcon) known.add(e.props.kmlIcon);
  for (const u of siteConfig.icons || []) known.add(typeof u === 'string' ? u : u.url);
  return [...known].slice(0, 60);
}

function iconTile(id, label, kind, current, onPick, extra) {
  const img = h('img', { alt: '', width: 40, height: 40, style: 'width:40px;height:40px;object-fit:contain' });
  iconPreview(store.project, id, kind, KINDS[kind]?.color || '#2563eb', ixcHost()).then((u) => { if (u) img.src = u; else img.replaceWith(h('span', { class: 'muted', style: 'height:40px;display:flex;align-items:center;font-size:11px' }, 'não carregou')); });
  return h('div', { class: `icon-tile${id === current ? ' active' : ''}`, title: label },
    h('button', { onclick: () => onPick(id) }, img, h('span', null, label)), extra || null);
}

function pickIcon(kind, current, onPick) {
  let m = null;
  const pick = (id) => { m?.close(); onPick(id); };
  const body = h('div', null);
  const render = () => {
    const p = store.project;
    clear(body,
      h('h4', null, 'Miniaturas 3D'),
      h('div', { class: 'icon-grid' }, Object.entries(MINI3D).map(([k, label]) => iconTile(`3d:${k}`, label, kind, current, pick))),
      h('h4', null, 'Símbolos em círculo'),
      h('div', { class: 'icon-grid' },
        iconTile('pin', 'Pino com sigla', kind, current, pick),
        ...Object.entries(BUILTIN).map(([k, v]) => iconTile(`b:${k}`, v.label, kind, current, pick))),
      h('h4', null, 'Ícones do IXC'),
      h('p', { class: 'muted', style: 'font-size:12px;margin:-4px 0 8px' }, `Vêm do seu IXC (${ixcHost()}) pelo próprio servidor do mapa, incluindo os ícones dos KMZ importados.`),
      h('div', { class: 'icon-grid' }, ixcIconUrls().map((u) => iconTile(`x:${u}`, decodeURIComponent(u.split('/').pop()).replace(/\.[a-z]+$/i, ''), kind, current, pick))),
      h('h4', null, 'Seus ícones'),
      h('div', { class: 'icon-grid' },
        ...(p.icons || []).map((ic) => iconTile(`u:${ic.id}`, ic.name, kind, current, pick,
          h('button', { class: 'icon-del', title: 'Remover ícone', onclick: () => { store.checkpoint(); p.icons = p.icons.filter((x) => x !== ic); store.changed(); render(); } }, '✕')))),
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('button', { class: 'btn primary', onclick: async () => {
          const f = await pickFile('image/png,image/jpeg,image/webp,image/svg+xml');
          if (!f) return;
          try {
            const data = await readIconFile(f);
            store.checkpoint();
            p.icons = [...(p.icons || []), { id: uid('i'), name: f.name.replace(/\.[a-z]+$/i, ''), data }];
            store.changed();
            render();
          } catch (err) { toast(`Imagem inválida: ${err.message}`, 'error'); }
        } }, '+ Enviar imagem'),
        h('button', { class: 'btn', onclick: () => {
          const u = prompt('Endereço da imagem (PNG/SVG). Do seu IXC: https://' + ixcHost() + '/images/…');
          if (u && /^https?:\/\/|^[\w./-]+\.(png|svg|jpe?g|webp)$/i.test(u.trim())) pick(`x:${u.trim()}`);
        } }, 'Por endereço…')),
      h('p', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, 'Imagens de outros sites só funcionam se o site permitir (CORS). Se não carregar, baixe a imagem e use "Enviar imagem".'));
  };
  render();
  m = modal(`Ícone · ${KINDS[kind]?.label || 'item'}`, body, { wide: false });
}

// tira os ícones escolhidos (do tipo e de cada item) para o tipo voltar ao ícone padrão; devolve quantos itens mudaram
function resetKindIcon(project, kind) {
  let n = 0;
  if (project.kindIcons?.[kind]) { delete project.kindIcons[kind]; n++; }
  for (const e of project.elements) if (e.kind === kind && e.props?.icone) { delete e.props.icone; n++; }
  return n;
}

// usa nos tipos os ícones que vieram no KMZ (o mais comum de cada tipo)
function useKmzIcons() {
  const p = store.project;
  const by = {};
  for (const e of p.elements) if (e.props.kmlIcon) { by[e.kind] ||= {}; by[e.kind][e.props.kmlIcon] = (by[e.kind][e.props.kmlIcon] || 0) + 1; }
  const kinds = Object.keys(by);
  if (!kinds.length) { toast('Os pontos importados não trazem ícone no KMZ.', 'warn'); return; }
  store.checkpoint();
  p.kindIcons = { ...(p.kindIcons || {}) };
  for (const k of kinds) p.kindIcons[k] = `x:${Object.entries(by[k]).sort((a, b) => b[1] - a[1])[0][0]}`;
  store.changed();
  toast(`Ícones do KMZ aplicados a: ${kinds.map((k) => KINDS[k].short).join(', ')}.`);
}

function iconPreviewImg(id, kind, color) {
  const img = h('img', { alt: '', width: 30, height: 30, style: 'width:30px;height:30px;object-fit:contain;flex:none' });
  iconPreview(store.project, id, kind, color, ixcHost()).then((u) => { if (u) img.src = u; });
  return img;
}

// projeto já importado: caixas sem cor própria herdam a cor do cabo (PON) que chega nelas
function colorBoxesFromCables() {
  const p = store.project;
  const comCor = p.cables.filter((c) => /^#[0-9a-f]{6}$/i.test(c.props.cor || '')).length;
  if (!comCor) { toast('Nenhum cabo do projeto tem cor própria do KMZ. Reimporte o KMZ do IXC ou defina a cor dos cabos.', 'warn', 8000); return; }
  store.checkpoint();
  // recalcula também as que já tinham herdado de um cabo
  for (const e of p.elements) if (e.props.corOrigem === 'cabo') { delete e.props.cor; delete e.props.corOrigem; }
  const n = inferColorsFromCables(p.elements, p.cables);
  store.changed();
  toast(n ? `${n} caixas/pontos coloridos com a cor do cabo da PON.` : 'Nenhum ponto sem cor perto de um cabo colorido.', n ? 'info' : 'warn', 6000);
}

// atualiza só cor e PON dos elementos que já existem (mesmo nome perto, ou mesma posição)
async function updateColorsFromKml() {
  const file = await pickFile('.kml,.kmz');
  if (!file) return;
  try {
    const arc = await readKmlArchive(file);
    const r = parseKml(arc.text, { snapMeters: 0 });
    const unresolved = await resolveIconColors(r.elements, arc.zip, arc.base);
    store.checkpoint();
    let n = 0;
    const els = store.project.elements;
    for (const src of r.elements) {
      if (!src.props.cor && !src.props.pon) continue;
      const pos = [src.lng, src.lat];
      const nm = src.name.trim().toLowerCase();
      const target = els.find((e) => e.name.trim().toLowerCase() === nm && dist([e.lng, e.lat], pos) < 50) || els.find((e) => dist([e.lng, e.lat], pos) < 2);
      if (!target) continue;
      if (src.props.cor) target.props.cor = src.props.cor;
      if (src.props.pon) target.props.pon = src.props.pon;
      n++;
    }
    store.changed();
    toast(`${n} elementos atualizados com a cor/PON do KMZ.`, n ? 'info' : 'warn', 6000);
    noteColors(r, unresolved, true);
  } catch (err) {
    toast(`Falha ao ler o arquivo: ${err.message}`, 'error');
  }
}

async function importReference() {
  const file = await pickFile('.kml,.kmz,.geojson,.json');
  if (!file) return;
  try {
    let fc;
    if (/\.(geo)?json$/i.test(file.name)) {
      fc = JSON.parse(await file.text());
      if (fc.type === 'Feature') fc = { type: 'FeatureCollection', features: [fc] };
    } else {
      const r = parseKml(await readKmlFile(file), { snapMeters: 0 });
      fc = { type: 'FeatureCollection', features: [
        ...r.elements.map((e) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [e.lng, e.lat] }, properties: { name: e.name } })),
        ...r.cables.map((c) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: c.coords }, properties: { name: c.name } })),
        ...r.refFeatures,
      ] };
    }
    const colors = ['#64748b', '#a78bfa', '#f472b6', '#34d399', '#fbbf24', '#60a5fa'];
    store.checkpoint();
    store.project.refs.push({ id: uid('r'), name: file.name, color: colors[store.project.refs.length % colors.length], visible: true, geojson: fc });
    store.changed();
    fit(fc.features.flatMap(coordsOf));
    toast(`Referência adicionada: ${fc.features.length} feições.`);
  } catch (err) {
    toast(`Falha ao ler o arquivo: ${err.message}`, 'error');
  }
}

// gid = exporta só aquele projeto; sem gid = todos os projetos abertos
async function exportKml(fmt, gid = null) {
  const all = store.project;
  const g = gid && store.group(gid);
  const p = g ? { ...all, name: g.name, elements: all.elements.filter((e) => e.pid === gid), cables: all.cables.filter((c) => c.pid === gid) } : { ...all, name: all.groups.length > 1 ? 'Projetos FTTH' : all.groups[0].name };
  const opts = { cableLength: (c) => cableLength(all, c).total };
  if (fmt === 'kmz') {
    // cada ícone (desenho + cor da PON) vira um PNG dentro do KMZ
    const files = new Map(), hrefOf = new Map(), byEl = new Map();
    for (const e of p.elements) {
      if (e.kind === 'poste') continue;
      const id = iconIdFor(all, e), color = elColor(e), key = `${id}|${e.kind}|${color}`;
      if (!hrefOf.has(key)) {
        try {
          const c = await iconCanvas(all, id === 'pin' ? `pin:${e.kind}` : id, e.kind, color, false, ixcHost());
          const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
          const path = `files/icone-${hrefOf.size + 1}.png`;
          files.set(path, blob);
          hrefOf.set(key, { href: path, bottom: anchorOf(id) === 'bottom' });
        } catch { hrefOf.set(key, null); }
      }
      byEl.set(e.id, hrefOf.get(key));
    }
    opts.files = files;
    opts.iconHref = (e) => byEl.get(e.id) || null;
    download(`${slug(p.name)}.kmz`, await toKmz(p, opts));
  }
  else download(`${slug(p.name)}.kml`, toKml(p, opts), 'application/vnd.google-earth.kml+xml');
}

function exportMenu(x, y) {
  const gs = store.project.groups;
  if (gs.length < 2) { exportKml('kmz'); return; }
  showMenu(x, y, ['Exportar KMZ', { label: 'Todos os projetos', icon: 'folder', fn: () => exportKml('kmz') }, '-',
    ...gs.map((g) => ({ label: g.name, icon: 'copy', fn: () => exportKml('kmz', g.id) }))]);
}

function dedupeProject() {
  store.checkpoint();
  const r = removeDuplicates(store);
  store.changed();
  toast(r.elements || r.cables ? `Removidos ${r.elements} pontos e ${r.cables} cabos duplicados.` : 'Nenhum duplicado encontrado.', r.elements || r.cables ? 'info' : 'warn', 6000);
}

async function openProjectFile() {
  const file = await pickFile('.json,application/json');
  if (!file) return;
  try {
    const j = JSON.parse(await file.text());
    if (!Array.isArray(j.elements) || !Array.isArray(j.cables)) throw new Error('não é um projeto Fiber 3D');
    for (const o of store.project.overlays) removeOverlayLayer(o);
    store.replace(j);
    for (const o of store.project.overlays) addOverlayLayer(o);
    fit([...store.project.elements.map((e) => [e.lng, e.lat]), ...store.project.cables.flatMap((c) => c.coords)]);
    toast('Projeto aberto.');
  } catch (err) {
    toast(`Arquivo inválido: ${err.message}`, 'error');
  }
}

function newProject() {
  if (!confirm('Começar um projeto novo? O atual pode ser recuperado com Ctrl+Z nesta sessão — exporte antes se quiser guardar.')) return;
  for (const o of store.project.overlays) removeOverlayLayer(o);
  store.replace(emptyProject());
  state.sel = null;
  renderProps();
}

/* ------------------------------------------------------------ materiais -------------------------------------------------------------- */

function bomTab() {
  const p = store.project;
  const rows = materials(p);
  const ctos = p.elements.filter((e) => e.kind === 'cto');
  const graph = buildGraph(p);
  const budgets = ctos.map((e) => ({ e, b: powerBudget(p, e, graph) }));
  return [
    h('h4', null, 'Lista de materiais'),
    rows.length ? h('table', null, h('thead', null, h('tr', null, h('th', null, 'Item'), h('th', null, 'Qtd'))),
      h('tbody', null, rows.map((r) => h('tr', null, h('td', null, h('small', { class: 'muted' }, r.grupo), h('br'), r.item), h('td', { class: 'num' }, `${r.qtd.toLocaleString('pt-BR')} ${r.un}`))))) : h('p', { class: 'muted' }, 'Projeto vazio.'),
    h('div', { class: 'row', style: { marginTop: '8px' } }, h('button', { class: 'btn', onclick: () => download(`${slug(p.name)}-materiais.csv`, '﻿' + materialsCsv(rows), 'text/csv') }, 'Exportar CSV (Excel)')),
    h('h4', null, `Sinal estimado nas CTOs (${ctos.length})`),
    ctos.length ? h('table', null, h('thead', null, h('tr', null, h('th', null, 'CTO'), h('th', null, 'Distância'), h('th', null, 'Rx'))),
      h('tbody', null, budgets.map(({ e, b }) => h('tr', { style: { cursor: 'pointer' }, onclick: () => { select_({ type: 'el', id: e.id }); map.flyTo({ center: [e.lng, e.lat], zoom: 18.5 }); } },
        h('td', null, e.name), h('td', { class: 'num' }, b ? fmtM(b.distance) : '—'),
        h('td', { class: 'num' }, b ? h('span', { class: `badge ${b.ok ? 'ok' : 'bad'}` }, `${b.rx.toFixed(1)} dBm`) : h('span', { class: 'muted' }, 'sem POP')))))) : h('p', { class: 'muted' }, 'Nenhuma CTO.'),
    h('p', { class: 'muted' }, `Estimativa a 1310 nm: ${LOSS.fibraDbKm} dB/km, ${LOSS.fusao} dB por fusão, ${LOSS.conector} dB por conector e splitters das CEOs no caminho + o da CTO. Faixa aceitável: ${LOSS.rxMin} a ${LOSS.rxMax} dBm.`),
  ];
}

/* --------------------------------------------------------------- busca --------------------------------------------------------------- */

const searchInp = document.getElementById('search');
const searchRes = document.getElementById('search-results');
let searchTimer;
searchInp.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = searchInp.value.trim();
  if (q.length < 3) { searchRes.replaceChildren(); return; }
  searchTimer = setTimeout(() => runSearch(q), 450);
});
searchInp.addEventListener('keydown', (e) => { if (e.key === 'Escape') { searchRes.replaceChildren(); searchInp.blur(); } });
document.addEventListener('click', (e) => { if (!e.target.closest('.search')) searchRes.replaceChildren(); });

async function runSearch(q) {
  const ql = q.toLowerCase();
  const local = [...store.project.elements.filter((e) => e.name.toLowerCase().includes(ql) || String(e.props.numero || '').toLowerCase().includes(ql)).slice(0, 6)
    .map((e) => ({ label: `${KINDS[e.kind].short} · ${e.name}`, center: [e.lng, e.lat], sel: { type: 'el', id: e.id } })),
  ...store.project.cables.filter((c) => c.name.toLowerCase().includes(ql)).slice(0, 4).map((c) => ({ label: `Cabo · ${c.name}`, center: c.coords[0], sel: { type: 'cable', id: c.id } }))];
  const show = (geo) => clear(searchRes, [...local, ...geo].map((r) => h('button', { onclick: () => {
    map.flyTo({ center: r.center, zoom: 18, pitch: 60 });
    if (r.sel) select_(r.sel);
    searchRes.replaceChildren();
  } }, r.label)));
  const coord = parseCoordinate(q);
  if (coord) {
    local.unshift({ label: `📍 Coordenada ${coord[1].toFixed(6)}, ${coord[0].toFixed(6)} · ${fmtUTM(coord[1], coord[0])}`, center: coord });
    show([]);
    setAnaLayer('ana', { type: 'FeatureCollection', features: [ptF(coord)] });
    return;
  }
  show([]);
  try {
    const vb = CITY.viewbox.join(',');
    const url = `${SOURCES.nominatim}?format=jsonv2&limit=6&countrycodes=br&bounded=1&viewbox=${vb}&q=${encodeURIComponent(q)}`;
    const r = await fetch(url, { headers: { 'Accept-Language': 'pt-BR' } });
    const j = await r.json();
    show(j.map((x) => ({ label: x.display_name.replace(/, Região .*$/, ''), center: [Number(x.lon), Number(x.lat)] })));
  } catch { /* sem busca de endereços: fica só a busca local */ }
}

/* ===================================================== análises (documentação de rede FTTH) ===================================================== */

const ana = { viab: null, otdr: null, report: 'todas', otdrCable: null };

function setAnaLayer(id, fc) { map.getSource(id)?.setData(fc || EMPTY); }
const ptF = (c, props = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: props });
const lnF = (a, b, props = {}) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: [a, b] }, properties: props });

// --- viabilidade: CTOs mais próximas do endereço/ponto, com portas livres
function runViability(point, label = '') {
  const vis = new Set(visibleProject().elements.map((e) => e.id));
  const list = viability(store.project, point, { radius: Number(prefs.viabRaio) || 300, visibleIds: vis });
  const graph = buildGraph(store.project);
  for (const v of list) v.sinal = powerBudget(store.project, v.cto, graph);
  ana.viab = { point, label, list };
  setAnaLayer('ana', { type: 'FeatureCollection', features: [
    ...list.map((v, i) => lnF(point, [v.cto.lng, v.cto.lat], { cor: v.livres ? (i === 0 ? '#25d366' : '#fbbc04') : '#ff6b5e' })),
    ptF(point, { kind: 'alvo' }),
  ] });
  state.tab = 'analysis'; prefs.drawerTab = 'analysis'; setDrawer(true);
  const b = bboxOf([point, ...list.slice(0, 4).map((v) => [v.cto.lng, v.cto.lat])]);
  if (b) map.fitBounds(b, { padding: { top: 120, bottom: 120, left: 480, right: 120 }, maxZoom: 18.5, duration: 800 });
}

function createDropTo(v) {
  store.checkpoint();
  const cli = makeElement('cliente', ana.viab.point);
  if (ana.viab.label) cli.props.endereco = ana.viab.label;
  const cable = { id: uid('c'), pid: store.project.activeGroup, name: nextName('cabo'), coords: [[v.cto.lng, v.cto.lat], [...ana.viab.point]], nodes: [v.cto.id, cli.id], props: { ...defaultCableProps('drop'), fibras: 1 } };
  store.project.cables.push(cable);
  store.changed();
  toast(`Drop criado: ${v.cto.name} → cliente (${fmtM(lineLength(cable.coords))} em linha reta). Ajuste o traçado pelos postes se precisar.`, 'info', 8000);
  runViability(ana.viab.point, ana.viab.label);
}

// --- localizar rompimento: distância do OTDR a partir de uma ponta do cabo
function runOtdr(cableId, fromEnd, meters, catenaria, excesso) {
  const c = store.cable(cableId);
  if (!c || !(meters > 0)) { toast('Escolha o cabo e informe a distância medida.', 'warn'); return; }
  const r = locateOnCable(store.project, c, fromEnd ? c.coords.length - 1 : 0, meters, { catenaria: catenaria / 100, excesso: excesso / 100 });
  const start = fromEnd ? c.coords[c.coords.length - 1] : c.coords[0];
  ana.otdr = { ...r, cable: c.name, meters, start };
  setAnaLayer('ana-otdr', { type: 'FeatureCollection', features: [ptF(r.point, { kind: 'rompimento' }), ptF(start, { kind: 'origem' })] });
  map.flyTo({ center: r.point, zoom: 19, pitch: 55, duration: 1200 });
  renderTab();
}

function ctoReport() {
  const p = store.project;
  const rows = p.elements.filter((e) => e.kind === 'cto').map((e) => {
    const u = ctoUsage(p, e);
    return { e, usadas: u.usadas, total: u.total, pct: u.total ? u.usadas / u.total : 0, projeto: store.group(e.pid)?.name || '' };
  });
  const f = { todas: () => true, lotadas: (r) => r.total && r.usadas >= r.total, quase: (r) => r.pct >= 0.8 && r.usadas < r.total, vazias: (r) => r.usadas === 0 }[ana.report] || (() => true);
  return rows.filter(f).sort((a, b) => b.pct - a.pct || a.e.name.localeCompare(b.e.name, 'pt-BR', { numeric: true }));
}

function analysisPanel() {
  const p = store.project;
  const v = ana.viab;
  const cables = [...p.cables].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
  if (!ana.otdrCable && state.sel?.type === 'cable') ana.otdrCable = state.sel.id;
  const cab = store.cable(ana.otdrCable) || cables[0];
  const endName = (i) => { const n = cab?.nodes[i]; return (n && store.el(n)?.name) || (i === 0 ? 'início do cabo' : 'fim do cabo'); };
  const metros = h('input', { type: 'number', min: 0, step: 1, placeholder: 'ex.: 1250', value: ana.otdr?.meters || '' });
  const cat = h('input', { type: 'number', min: 0, max: 10, step: 0.5, value: prefs.otdrCat ?? 3 });
  const exc = h('input', { type: 'number', min: 0, max: 10, step: 0.5, value: prefs.otdrExc ?? 0 });
  const fromSel = select([[0, `a partir de ${endName(0)}`], [1, `a partir de ${endName((cab?.coords.length || 1) - 1)}`]], prefs.otdrFrom || 0, (x) => { prefs.otdrFrom = Number(x); });
  const report = ctoReport();
  return [
    h('h4', null, 'Viabilidade de atendimento'),
    h('div', { class: 'hint' },
      h('p', null, 'Pesquise o endereço do cliente ou clique no mapa: aparecem as CTOs mais próximas com portas livres, a distância e o drop estimado.'),
      h('div', { class: 'row' },
        h('button', { class: `btn ${state.tool === 'viab' ? 'active' : 'primary'}`, onclick: () => setTool(state.tool === 'viab' ? 'select' : 'viab') }, icon('target', 16), state.tool === 'viab' ? 'Clique no mapa…' : 'Analisar um ponto'),
        h('label', { class: 'row', style: { gap: '6px' } }, 'raio', h('input', { type: 'number', min: 50, max: 2000, step: 50, value: prefs.viabRaio || 300, style: 'width:80px', onchange: (e) => { prefs.viabRaio = Number(e.target.value); savePrefs(); } }), 'm'))),
    v ? h('div', { style: { marginTop: '10px' } },
      h('p', { class: 'muted', style: { margin: '0 0 6px' } }, v.label || `${v.point[1].toFixed(6)}, ${v.point[0].toFixed(6)}`),
      v.list.length ? h('table', null, h('thead', null, h('tr', null, h('th', null, 'CTO'), h('th', null, 'Livres'), h('th', null, 'Drop'), h('th', null, ''))),
        h('tbody', null, v.list.map((x) => h('tr', { style: { cursor: 'pointer' }, onclick: () => { select_({ type: 'el', id: x.cto.id }); } },
          h('td', null, h('b', null, x.cto.name), h('br'), h('small', { class: 'muted' }, `${fmtM(x.dist)} · ${x.cto.props.pon ? `PON ${x.cto.props.pon} · ` : ''}${x.sinal ? `${x.sinal.rx.toFixed(1)} dBm` : 'sem POP'}`)),
          h('td', null, h('span', { class: `badge ${x.livres ? 'ok' : 'bad'}` }, `${x.livres}/${x.total}`)),
          h('td', { class: 'num' }, `~${x.drop} m`),
          h('td', null, x.livres ? h('button', { class: 'btn xs', onclick: (e) => { e.stopPropagation(); createDropTo(x); } }, '+ drop') : null))))) : h('p', { class: 'muted' }, 'Nenhuma CTO no raio informado.'),
      h('button', { class: 'btn xs', style: { marginTop: '6px' }, onclick: () => { ana.viab = null; setAnaLayer('ana'); renderTab(); } }, 'Limpar')) : null,

    h('h4', null, 'Localizar rompimento (OTDR)'),
    cables.length ? h('div', { class: 'hint' },
      field('Cabo', select(cables.map((c) => [c.id, `${c.name} · ${c.props.fibras} FO`]), cab?.id, (x) => { ana.otdrCable = x; renderTab(); })),
      field('Ponta onde o OTDR foi ligado', fromSel),
      field('Distância medida no OTDR (m)', metros),
      h('div', { class: 'grid2' }, field('Catenária aéreo (%)', cat), field('Excesso da fibra (%)', exc)),
      h('button', { class: 'btn primary block', onclick: () => {
        prefs.otdrCat = Number(cat.value); prefs.otdrExc = Number(exc.value); savePrefs();
        runOtdr(cab.id, Number(fromSel.value) === 1, Number(metros.value), Number(cat.value), Number(exc.value));
      } }, icon('target', 16), 'Localizar no mapa'),
      ana.otdr ? h('div', { style: { marginTop: '10px' } },
        ana.otdr.remaining > 0
          ? h('p', null, h('b', null, `A medição passa ${fmtM(ana.otdr.remaining)} do fim do cabo ${ana.otdr.cable}.`), ' Continue no cabo seguinte com essa distância restante.')
          : h('p', null, h('b', null, 'Ponto provável: '), `${fmtM(ana.otdr.along)} de traçado a partir da ponta`, ana.otdr.inReserve ? ` (dentro da reserva técnica ${ana.otdr.inReserve})` : '', '.'),
        h('p', { class: 'muted' }, `${ana.otdr.point[1].toFixed(6)}, ${ana.otdr.point[0].toFixed(6)} · ${fmtUTM(ana.otdr.point[1], ana.otdr.point[0])}`),
        h('div', { class: 'row' },
          h('button', { class: 'btn xs', onclick: () => openStreetView(ana.otdr.point, 'Rompimento provável') }, 'Foto da rua'),
          h('button', { class: 'btn xs', onclick: () => copyText(`${ana.otdr.point[1].toFixed(6)}, ${ana.otdr.point[0].toFixed(6)}`) }, 'Copiar coordenada'),
          h('button', { class: 'btn xs', onclick: () => { ana.otdr = null; setAnaLayer('ana-otdr'); renderTab(); } }, 'Limpar'))) : null,
      h('p', { class: 'muted', style: { marginTop: '8px', fontSize: '12px' } }, 'A fibra é mais longa que o traçado: o cálculo soma a catenária dos cabos aéreos, o excesso da fibra no tubo e as reservas técnicas do caminho.'))
      : h('p', { class: 'muted' }, 'Nenhum cabo no projeto.'),

    h('h4', null, `Ocupação das CTOs (${report.length})`),
    h('div', { class: 'row', style: { marginBottom: '8px' } },
      select([['todas', 'Todas'], ['lotadas', 'Lotadas'], ['quase', '80% ou mais'], ['vazias', 'Sem clientes']], ana.report, (x) => { ana.report = x; renderTab(); }),
      h('button', { class: 'btn xs', onclick: () => {
        const q = (x) => `"${String(x).replace(/"/g, '""')}"`;
        const csv = ['CTO;Projeto;PON;Portas;Usadas;Livres;Ocupação;Latitude;Longitude', ...report.map((r) => [q(r.e.name), q(r.projeto), q(r.e.props.pon || ''), r.total, r.usadas, Math.max(0, r.total - r.usadas), `${Math.round(r.pct * 100)}%`, r.e.lat.toFixed(6), r.e.lng.toFixed(6)].join(';'))].join('\r\n');
        download('ocupacao-ctos.csv', '﻿' + csv, 'text/csv');
      } }, 'Exportar CSV')),
    report.length ? h('table', null, h('tbody', null, report.slice(0, 400).map((r) => h('tr', { style: { cursor: 'pointer' }, onclick: () => { select_({ type: 'el', id: r.e.id }); flyToSel({ type: 'el', id: r.e.id }); } },
      h('td', null, r.e.name, h('div', { class: 'occ' }, h('i', { style: `width:${Math.min(100, Math.round(r.pct * 100))}%;background:${r.pct >= 1 ? 'var(--bad)' : r.pct >= 0.8 ? 'var(--warn)' : 'var(--ok)'}` }))),
      h('td', { class: 'num' }, `${r.usadas}/${r.total}`))))) : h('p', { class: 'muted' }, 'Nenhuma CTO nesse filtro.'),
  ];
}

/* ===================================================== tabela de atributos (como no QGIS) ===================================================== */

const tbl = { tab: 'el', q: '', kind: '', sort: 'name', dir: 1, limit: 300 };
const tableEl = document.getElementById('attr');
function toggleTable(open = tableEl.hidden) {
  tableEl.hidden = !open;
  document.body.classList.toggle('table-open', open);
  for (const b of document.querySelectorAll('.rail-btn[data-panel=table]')) b.classList.toggle('active', open);
  if (open) renderTable();
}
function renderTable() {
  if (tableEl.hidden) return;
  const p = store.project;
  const q = tbl.q.trim().toLowerCase();
  const grp = (x) => store.group(x.pid)?.name || '';
  let rows, cols;
  if (tbl.tab === 'el') {
    cols = [['name', 'Nome', (e) => e.name, 'name'], ['kind', 'Tipo', (e) => KINDS[e.kind]?.short], ['grupo', 'Projeto', grp], ['pon', 'PON', (e) => e.props.pon || '', 'pon'],
      ['portas', 'Portas', (e) => (e.kind === 'cto' ? `${ctoUsage(p, e).usadas}/${e.props.portas}` : '')], ['numero', 'Nº poste', (e) => e.props.numero || '', 'numero'],
      ['lat', 'Latitude', (e) => e.lat.toFixed(6)], ['lng', 'Longitude', (e) => e.lng.toFixed(6)], ['obs', 'Observações', (e) => e.props.obs || '', 'obs']];
    rows = p.elements.filter((e) => (!tbl.kind || e.kind === tbl.kind) && (!q || `${e.name} ${e.props.pon || ''} ${e.props.numero || ''} ${e.props.obs || ''}`.toLowerCase().includes(q)));
  } else {
    cols = [['name', 'Nome', (c) => c.name, 'name'], ['tipo', 'Tipo', (c) => CABLE_TYPES[c.props.tipo]?.label], ['grupo', 'Projeto', grp], ['fibras', 'Fibras', (c) => c.props.fibras],
      ['lanc', 'Lançamento', (c) => (c.props.lancamento === 'subterraneo' ? 'Subterrâneo' : 'Aéreo')], ['len', 'Comprimento (m)', (c) => Math.round(cableLength(p, c).total)], ['modelo', 'Modelo', (c) => c.props.modelo || '', 'modelo'], ['obs', 'Observações', (c) => c.props.obs || '', 'obs']];
    rows = p.cables.filter((c) => (!tbl.kind || c.props.tipo === tbl.kind) && (!q || `${c.name} ${c.props.modelo || ''} ${c.props.obs || ''}`.toLowerCase().includes(q)));
  }
  const col = cols.find((c) => c[0] === tbl.sort) || cols[0];
  rows.sort((a, b) => String(col[2](a) ?? '').localeCompare(String(col[2](b) ?? ''), 'pt-BR', { numeric: true }) * tbl.dir);
  const editable = (obj, key, val) => {
    const inp = h('input', { value: val ?? '', class: 'cell' });
    inp.addEventListener('change', () => { store.checkpoint(); if (key === 'name') obj.name = inp.value; else obj.props[key] = inp.value; store.changed('props'); });
    inp.addEventListener('click', (e) => e.stopPropagation());
    return inp;
  };
  const exportCsv = () => {
    const qq = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
    download(tbl.tab === 'el' ? 'elementos.csv' : 'cabos.csv', '﻿' + [cols.map((c) => qq(c[1])).join(';'), ...rows.map((r) => cols.map((c) => qq(c[2](r))).join(';'))].join('\r\n'), 'text/csv');
  };
  const kinds = tbl.tab === 'el' ? KIND_ORDER.map((k) => [k, KINDS[k].label]) : Object.entries(CABLE_TYPES).map(([k, d]) => [k, d.label]);
  const search = h('input', { type: 'search', placeholder: 'Filtrar…', value: tbl.q, oninput: (e) => { tbl.q = e.target.value; const pos = e.target.selectionStart; renderTable(); const n = tableEl.querySelector('.attr-head input[type=search]'); n.focus(); n.setSelectionRange(pos, pos); } });
  clear(tableEl,
    h('div', { class: 'attr-head' },
      h('div', { class: 'seg2' },
        h('button', { class: tbl.tab === 'el' ? 'active' : '', onclick: () => { tbl.tab = 'el'; tbl.kind = ''; renderTable(); } }, `Elementos (${p.elements.length})`),
        h('button', { class: tbl.tab === 'cab' ? 'active' : '', onclick: () => { tbl.tab = 'cab'; tbl.kind = ''; renderTable(); } }, `Cabos (${p.cables.length})`)),
      select([['', 'Todos os tipos'], ...kinds], tbl.kind, (x) => { tbl.kind = x; renderTable(); }),
      search,
      h('span', { class: 'muted' }, `${rows.length} linhas`),
      h('span', { style: { flex: 1 } }),
      h('button', { class: 'btn xs', onclick: exportCsv }, 'Exportar CSV'),
      h('button', { class: 'icon-btn sm', title: 'Fechar tabela', onclick: () => toggleTable(false) }, icon('close', 16))),
    h('div', { class: 'attr-body' }, h('table', null,
      h('thead', null, h('tr', null, cols.map((c) => h('th', { onclick: () => { tbl.dir = tbl.sort === c[0] ? -tbl.dir : 1; tbl.sort = c[0]; renderTable(); } }, c[1], tbl.sort === c[0] ? (tbl.dir > 0 ? ' ▲' : ' ▼') : '')))),
      h('tbody', null, rows.slice(0, tbl.limit).map((r) => h('tr', { class: state.sel?.id === r.id ? 'sel' : '', onclick: () => { const s = { type: tbl.tab === 'el' ? 'el' : 'cable', id: r.id }; select_(s); flyToSel(s); } },
        cols.map((c) => h('td', null, c[3] ? editable(r, c[3], c[2](r)) : c[2](r))))))),
      rows.length > tbl.limit ? h('button', { class: 'btn xs', style: { margin: '8px' }, onclick: () => { tbl.limit += 500; renderTable(); } }, `mostrar mais (${rows.length - tbl.limit})`) : null));
}

/* ===================================================== camadas externas WMS / XYZ (como no QGIS) ===================================================== */

function extTiles(l) {
  if (l.type === 'wms') {
    const sep = l.url.includes('?') ? '&' : '?';
    return `${l.url}${sep}SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1&LAYERS=${encodeURIComponent(l.layers || '')}&STYLES=&FORMAT=image/png&TRANSPARENT=true&SRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}`;
  }
  return l.url;
}
function drawExtLayers() {
  const list = store.project.extLayers || [];
  for (const l of map.getStyle().layers.filter((x) => x.id.startsWith('ext-'))) { map.removeLayer(l.id); }
  for (const id of Object.keys(map.getStyle().sources).filter((x) => x.startsWith('ext-'))) map.removeSource(id);
  for (const l of list) {
    map.addSource(`ext-${l.id}`, { type: 'raster', tiles: [extTiles(l)], tileSize: 256, maxzoom: 20, attribution: l.name });
    map.addLayer({ id: `ext-${l.id}`, type: 'raster', source: `ext-${l.id}`, layout: { visibility: l.visible === false ? 'none' : 'visible' }, paint: { 'raster-opacity': l.opacity ?? 0.8 } }, 'refs-fill');
  }
}
function extLayersSection() {
  const p = store.project;
  const name = h('input', { type: 'text', placeholder: 'ex.: Planta cadastral da prefeitura' });
  const url = h('input', { type: 'text', placeholder: 'https://servidor/wms  ou  https://…/{z}/{x}/{y}.png' });
  const layers = h('input', { type: 'text', placeholder: 'nome da camada (só WMS)' });
  let type = 'xyz';
  return [
    h('h4', null, `Camadas externas WMS / XYZ (${(p.extLayers || []).length})`),
    ...(p.extLayers || []).map((l) => h('div', { class: 'hint', style: { marginBottom: '6px' } },
      h('div', { class: 'row' }, check(h('span', { style: { flex: 1 } }, l.name), l.visible !== false, (on) => { l.visible = on; map.setLayoutProperty(`ext-${l.id}`, 'visibility', on ? 'visible' : 'none'); store.changed(); }),
        h('button', { class: 'btn xs', title: 'Remover', onclick: () => { store.checkpoint(); p.extLayers = p.extLayers.filter((x) => x !== l); drawExtLayers(); store.changed(); } }, '✕')),
      field('Opacidade', h('input', { type: 'range', min: 0.1, max: 1, step: 0.05, value: l.opacity ?? 0.8, oninput: (e) => { l.opacity = Number(e.target.value); map.setPaintProperty(`ext-${l.id}`, 'raster-opacity', l.opacity); }, onchange: () => store.changed() })))),
    h('details', null, h('summary', { class: 'muted' }, '+ Adicionar camada externa'),
      h('div', { style: { marginTop: '8px' } },
        field('Tipo', select([['xyz', 'XYZ / TMS (…/{z}/{x}/{y}.png)'], ['wms', 'WMS']], type, (v2) => { type = v2; })),
        field('Nome', name), field('Endereço', url), field('Camada (WMS)', layers),
        h('button', { class: 'btn primary', onclick: () => {
          const u = url.value.trim();
          if (!/^https:\/\//i.test(u)) { toast('Use um endereço https://', 'warn'); return; }
          if (type === 'xyz' && !/\{z\}/.test(u)) { toast('O endereço XYZ precisa ter {z}, {x} e {y}.', 'warn'); return; }
          store.checkpoint();
          p.extLayers = [...(p.extLayers || []), { id: uid('w'), name: name.value.trim() || u.split('/')[2], type, url: u, layers: layers.value.trim(), opacity: 0.8, visible: true }];
          drawExtLayers(); store.changed(); renderTab();
        } }, 'Adicionar'))),
  ];
}

/* ===================================================== importar pontos (CSV / GeoJSON / Shapefile) ===================================================== */

async function importPoints() {
  const file = await pickFile('.csv,.txt,.geojson,.json,.zip,.shp');
  if (!file) return;
  let feats = [], skipped = 0;
  try {
    if (/\.(zip|shp)$/i.test(file.name)) feats = await readShapefile(file);
    else if (/\.(geo)?json$/i.test(file.name)) { const j = JSON.parse(await file.text()); feats = j.type === 'Feature' ? [j] : j.features || []; }
    else { const r = csvToFeatures(await file.text()); feats = r.features; skipped = r.skipped; }
  } catch (err) { toast(`Não foi possível ler o arquivo: ${err.message}`, 'error', 8000); return; }
  const pts = feats.filter((f) => f.geometry?.type === 'Point' || f.geometry?.type === 'MultiPoint')
    .flatMap((f) => (f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates).map((c) => ({ c, props: f.properties || {} })));
  const lines = feats.filter((f) => /LineString/.test(f.geometry?.type || ''));
  if (!pts.length && !lines.length) { toast('Nenhum ponto ou linha encontrado no arquivo (para CSV: colunas latitude/longitude ou este/norte em UTM).', 'warn', 8000); return; }
  let kind = 'poste', dest = 'novo';
  const b = bboxOf(pts.map((x) => x.c).concat(lines.flatMap((l) => l.geometry.type === 'LineString' ? l.geometry.coordinates : l.geometry.coordinates.flat())));
  const m = modal(`Importar ${file.name}`, h('div', null,
    h('p', null, `${pts.length} pontos${lines.length ? ` e ${lines.length} linhas` : ''} encontrados${skipped ? ` (${skipped} linhas sem coordenada ignoradas)` : ''}.`),
    pts.length ? field('Os pontos são', select(KIND_ORDER.map((k) => [k, KINDS[k].label]), kind, (x) => { kind = x; })) : null,
    lines.length ? h('p', { class: 'muted' }, 'As linhas entram como cabos de distribuição (ajuste depois).') : null,
    field('Colocar em', select([['novo', `Novo projeto "${file.name.replace(/\.[a-z]+$/i, '')}"`], ['ativo', `Projeto ativo (${store.active.name})`]], dest, (x) => { dest = x; })),
    h('p', { class: 'muted', style: { fontSize: '12px' } }, 'Postes a menos de 1,5 m de um poste existente não são duplicados. O nome vem das colunas nome/número/plaqueta/id; as demais colunas ficam guardadas nos dados do item.'),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => {
      m.close();
      store.checkpoint();
      const p = store.project;
      let gid = p.activeGroup;
      if (dest === 'novo') { const g = store.addGroup(file.name.replace(/\.[a-z]+$/i, '')); gid = g.id; p.activeGroup = gid; }
      const same = p.elements.filter((e) => e.kind === kind);
      let n = 0, dup = 0;
      for (const { c, props } of pts) {
        if (!isFinite(c[0]) || !isFinite(c[1])) continue;
        if (same.some((e) => dist([e.lng, e.lat], c) < 1.5)) { dup++; continue; }
        const e = makeElement(kind, [c[0], c[1]]);
        e.pid = gid;
        const nm = featureName(props);
        if (nm) { e.name = nm; if (kind === 'poste') e.props.numero = nm; }
        e.props.kml = Object.fromEntries(Object.entries(props).filter(([, v]) => v !== '' && v != null).slice(0, 30).map(([k, v]) => [k, String(v)]));
        same.push(e); n++;
      }
      for (const f of lines) {
        const parts = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
        for (const coords of parts) {
          const cc = coords.map((x) => [x[0], x[1]]);
          if (cc.length < 2) continue;
          p.cables.push({ id: uid('c'), pid: gid, name: featureName(f.properties) || nextName('cabo'), coords: cc, nodes: cc.map(() => null), props: { ...defaultCableProps('distribuicao') } });
        }
      }
      snapCables(p.cables.filter((c) => c.pid === gid), p.elements, 3);
      store.changed();
      if (b) map.fitBounds(b, { padding: 80, maxZoom: 18 });
      toast(`${n} ${n === 1 ? 'item importado' : 'itens importados'} como ${KINDS[kind].label}${dup ? ` (${dup} já existiam e foram ignorados)` : ''}${lines.length ? `, ${lines.length} linhas como cabos` : ''}.`, 'info', 8000);
    } }, 'Importar'))));
}

/* ===================================================== imagem do mapa / impressão ===================================================== */

async function mapSnapshot() {
  return new Promise((resolve) => {
    map.once('render', () => resolve(map.getCanvas().toDataURL('image/png')));
    map.triggerRepaint();
  });
}
async function exportMapImage(print = false) {
  const shot = await mapSnapshot();
  const img = await new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = shot; });
  const logo = await new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = 'brand/logo-updown.png'; });
  const W = img.width, top = 70, bottom = 64, c = document.createElement('canvas');
  c.width = W; c.height = img.height + top + bottom;
  const g = c.getContext('2d');
  g.fillStyle = '#140058'; g.fillRect(0, 0, W, top);
  if (logo) g.drawImage(logo, 20, 17, (36 * logo.width) / logo.height, 36);
  g.fillStyle = '#fff'; g.font = '700 22px system-ui, sans-serif'; g.textBaseline = 'middle';
  const names = store.project.groups.filter((x) => x.visible !== false).map((x) => x.name).join(' · ');
  g.fillText(names || 'Projeto FTTH', 200, top / 2 - 8);
  g.font = '14px system-ui, sans-serif'; g.fillStyle = '#a9a3d9';
  const ctr = map.getCenter();
  g.fillText(`${new Date().toLocaleString('pt-BR')} · ${fmtUTM(ctr.lat, ctr.lng)} · ${ctr.lat.toFixed(5)}, ${ctr.lng.toFixed(5)}`, 200, top / 2 + 14);
  g.drawImage(img, 0, top);
  // norte
  g.save(); g.translate(W - 50, top + 50); g.rotate((-map.getBearing() * Math.PI) / 180);
  g.fillStyle = 'rgba(20,0,88,.85)'; g.beginPath(); g.arc(0, 0, 24, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#ff5a4e'; g.beginPath(); g.moveTo(0, -18); g.lineTo(7, 2); g.lineTo(-7, 2); g.fill();
  g.fillStyle = '#fff'; g.beginPath(); g.moveTo(0, 18); g.lineTo(7, -2); g.lineTo(-7, -2); g.fill();
  g.restore();
  // rodapé: legenda + escala
  g.fillStyle = '#140058'; g.fillRect(0, top + img.height, W, bottom);
  let x = 20; const y = top + img.height + bottom / 2;
  g.font = '13px system-ui, sans-serif'; g.textBaseline = 'middle';
  const vp = visibleProject();
  for (const k of KIND_ORDER) {
    const n = vp.elements.filter((e) => e.kind === k).length;
    if (!n) continue;
    g.fillStyle = KINDS[k].color; g.beginPath(); g.arc(x + 6, y, 6, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff'; const t = `${KINDS[k].short} (${n})`; g.fillText(t, x + 16, y); x += g.measureText(t).width + 34;
  }
  for (const [k, d] of Object.entries(CABLE_TYPES)) {
    const n = vp.cables.filter((cc) => cc.props.tipo === k).length;
    if (!n) continue;
    g.strokeStyle = d.color; g.lineWidth = 4; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 18, y); g.stroke();
    g.fillStyle = '#fff'; const t = `${d.label.split(' ')[0]} (${n})`; g.fillText(t, x + 24, y); x += g.measureText(t).width + 40;
  }
  const mpp = (40075016.686 * Math.cos((ctr.lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom()) / (img.width / map.getCanvas().clientWidth);
  const nice = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find((m) => m / mpp > 90) || 5000;
  const px = nice / mpp;
  g.fillStyle = '#fff'; g.fillRect(W - 30 - px, y + 6, px, 4);
  g.textAlign = 'right'; g.fillText(fmtM(nice), W - 30, y - 8); g.textAlign = 'left';
  if (map.getPitch() > 5) { g.fillStyle = '#fbbc04'; g.font = '12px system-ui'; g.fillText('vista inclinada: escala aproximada', W - 30 - px - 220, y + 8); }
  const url = c.toDataURL('image/png');
  if (!print) { const blob = await new Promise((r) => c.toBlob(r, 'image/png')); download(`mapa-${slug(names || 'projeto')}.png`, blob); return; }
  const area = document.getElementById('print-area');
  clear(area, h('img', { src: url, alt: 'Mapa' }));
  setTimeout(() => window.print(), 200);
}

/* --------------------------------------------- controles de navegação (canto inferior direito, como o Google Earth) --------------------------------------------- */

document.getElementById('props-close').appendChild(icon('close', 18));
document.getElementById('sv-close').appendChild(icon('close', 16));
document.getElementById('search-ico').appendChild(icon('search', 18));

const compassBtn = document.getElementById('ctl-compass');
const needle = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
needle.setAttribute('viewBox', '0 0 24 24');
needle.setAttribute('width', '26');
needle.setAttribute('height', '26');
needle.innerHTML = '<path d="M12 2.5l3.4 9.5H8.6z" fill="#ff5a4e"/><path d="M12 21.5l-3.4-9.5h6.8z" fill="#d9d5ff"/><circle cx="12" cy="12" r="1.7" fill="#140058"/>';
compassBtn.appendChild(needle);
const syncCompass = () => { needle.style.transform = `rotate(${-map.getBearing()}deg)`; };
map.on('rotate', syncCompass);
syncCompass();
compassBtn.onclick = () => map.easeTo({ bearing: 0, ...(Math.abs(map.getBearing()) < 1 ? { pitch: 0 } : {}), duration: 700 });

const btn3d = document.getElementById('ctl-3d');
const sync3d = () => { btn3d.textContent = map.getPitch() > 5 ? '2D' : '3D'; };
map.on('pitchend', sync3d);
sync3d();
btn3d.onclick = () => {
  const is3d = map.getPitch() > 5;
  map.easeTo({ pitch: is3d ? 0 : 60, bearing: is3d ? map.getBearing() : (map.getBearing() || -20), duration: 900 });
};

document.getElementById('ctl-zin').appendChild(icon('plus', 20));
document.getElementById('ctl-zout').appendChild(icon('minus', 20));
document.getElementById('ctl-zin').onclick = () => map.zoomIn({ duration: 300 });
document.getElementById('ctl-zout').onclick = () => map.zoomOut({ duration: 300 });
document.getElementById('ctl-full').appendChild(icon('fullscreen', 19));
document.getElementById('ctl-full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.());

// bonequinho: clique liga a ferramenta; arraste até uma rua para abrir a foto (como no Google)
const peg = document.getElementById('ctl-pegman');
peg.appendChild(icon('streetview', 24));
peg.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  const start = { x: e.clientX, y: e.clientY };
  let ghost = null;
  const move = (ev) => {
    if (!ghost && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 6) {
      ghost = h('div', { class: 'pegman-ghost' }, icon('streetview', 44));
      document.body.append(ghost);
      document.body.classList.add('pegman-drag');
      state.pegDrag = true;
      syncCoverage();
    }
    if (ghost) { ghost.style.left = `${ev.clientX}px`; ghost.style.top = `${ev.clientY}px`; }
  };
  const up = (ev) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    if (!ghost) { setTool(state.tool === 'streetview' ? 'select' : 'streetview'); return; }
    ghost.remove();
    document.body.classList.remove('pegman-drag');
    state.pegDrag = false;
    syncCoverage();
    const el = document.elementFromPoint(ev.clientX, ev.clientY);
    if (el && el.closest('#map')) {
      const r = map.getCanvas().getBoundingClientRect();
      const ll = map.unproject([ev.clientX - r.left, ev.clientY - r.top]);
      openStreetView([ll.lng, ll.lat]);
    }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
});

if (firstRun) { state.tab = 'help'; prefs.drawerOpen = true; }
panel.hidden = !prefs.drawerOpen;
syncTabs();
renderToolbar();
renderTab();
renderBanner();
updateStatus();

export { map, store, state, modal };
