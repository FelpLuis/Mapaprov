// Ícones dos elementos no mapa: biblioteca própria (na cor da PON), pino com sigla, imagens enviadas e ícones do IXC.
//
// Identificador de ícone:
//   'pin'         pino com a sigla do tipo (CEO, CTO, POP…)
//   'b:<nome>'    ícone da biblioteca (desenho branco num círculo com a cor do elemento)
//   'u:<id>'      imagem enviada pelo usuário (fica no projeto)
//   'x:<url>'     imagem por endereço (ex.: ícones do IXC, servidos pelo próprio site em ixc-icons/)

// desenhos em grade 24×24 (traço branco); f = também preenche
export const BUILTIN = {
  ceo: { label: 'Caixa de emenda (CEO)', d: ['M7 10a5 5 0 0 1 10 0v5H7z', 'M5 15h14', 'M9 18.5h6', 'M10 8.5h4'] },
  emenda: { label: 'Emenda horizontal', d: ['M4 9h16v6H4z', 'M1.5 12H4', 'M20 12h2.5', 'M8 9v6', 'M16 9v6'] },
  cto: { label: 'Caixa de atendimento (CTO)', d: ['M6 4h12v16H6z', 'M9 8h6', 'M9 11h6', 'M9 14h6', 'M9 17h2'] },
  nap: { label: 'CTO com portas', d: ['M5 5h14v11H5z', 'M8 16v3', 'M12 16v3', 'M16 16v3', 'M8 9h8', 'M8 12h8'] },
  splitter: { label: 'Splitter', d: ['M3 12h6', 'M9 12l9-6', 'M9 12l9 6', 'M9 12h9'] },
  pop: { label: 'POP / OLT', d: ['M5 4h14v16H5z', 'M8 8h8', 'M8 12h8', 'M8 16h8'] },
  armario: { label: 'Armário', d: ['M6 3h12v18H6z', 'M12 3v18', 'M10 11v2', 'M14 11v2'] },
  dio: { label: 'DIO', d: ['M3 8h18v8H3z', 'M6.5 11v2', 'M10 11v2', 'M13.5 11v2', 'M17 11v2'] },
  poste: { label: 'Poste', d: ['M12 3v18', 'M7 6h10', 'M8 6l-2 3', 'M16 6l2 3', 'M9 21h6'] },
  reserva: { label: 'Reserva técnica', d: ['M12 5a7 7 0 1 0 .01 0', 'M12 8.5a3.5 3.5 0 1 0 .01 0'] },
  cliente: { label: 'Cliente (casa)', d: ['M4 12l8-7 8 7', 'M6 11v8h12v-8', 'M10 19v-5h4v5'] },
  onu: { label: 'ONU / ONT', d: ['M4 9h16v7H4z', 'M7.5 12.5h1', 'M11 12.5h1', 'M9 16v3', 'M15 16v3'] },
  predio: { label: 'Prédio / condomínio', d: ['M6 21V4h12v17', 'M9 8h2', 'M13 8h2', 'M9 12h2', 'M13 12h2', 'M11 21v-4h2v4'] },
  torre: { label: 'Torre', d: ['M12 3L7 21', 'M12 3l5 18', 'M8.6 15h6.8', 'M10.2 9h3.6'] },
  alerta: { label: 'Atenção / ocorrência', d: ['M12 4l9 16H3z', 'M12 10v4', 'M12 17h.01'] },
  ponto: { label: 'Ponto', d: ['M12 9a3 3 0 1 0 .01 0'], f: true },
};

export const DEFAULT_KIND_ICON = { pop: '3d:pop', ceo: '3d:ceo', cto: '3d:cto', reserva: '3d:reserva', cliente: '3d:cliente', marcador: '3d:pin' };
const SIGLA = { pop: 'POP', ceo: 'CEO', cto: 'CTO', reserva: 'RT', cliente: 'house', marcador: 'dot', poste: 'P' };

export function iconIdFor(project, e) {
  return e.props?.icone || project.kindIcons?.[e.kind] || DEFAULT_KIND_ICON[e.kind] || 'pin';
}
export const isAsyncIcon = (id) => id.startsWith('u:') || id.startsWith('x:');
// miniaturas 3D, pinos e imagens ficam em pé sobre o ponto; símbolos em círculo ficam centralizados
export const anchorOf = (id) => (id.startsWith('b:') ? 'center' : 'bottom');

// nome da imagem no mapa (uma por ícone + cor + selecionado)
export function imageKey(id, kind, hex, sel) {
  return `ic~${encodeURIComponent(id === 'pin' ? `pin:${kind}` : id)}~${hex.replace('#', '')}~${sel ? 1 : 0}`;
}
export function parseKey(key) {
  const m = /^ic~([^~]+)~([0-9a-f]{6})~([01])$/i.exec(key);
  return m ? { id: decodeURIComponent(m[1]), color: `#${m[2]}`, sel: m[3] === '1' } : null;
}

const isLight = (color) => {
  const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.62;
};
const R = 2; // desenha em 2× para ficar nítido

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// pino (gota) com a sigla do tipo
export function pinCanvas(color, label, selected) {
  const W = 36 * R, H = 46 * R, cx = W / 2, cy = 16 * R, Rr = 13 * R;
  const c = canvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(4, 0, 30, .35)';
  g.beginPath(); g.ellipse(cx, H - 3 * R, 6 * R, 2.2 * R, 0, 0, Math.PI * 2); g.fill();
  g.beginPath();
  g.moveTo(cx, H - 3.5 * R);
  g.bezierCurveTo(cx - 3 * R, H - 12 * R, cx - Rr, cy + 8 * R, cx - Rr, cy);
  g.arc(cx, cy, Rr, Math.PI, 0);
  g.bezierCurveTo(cx + Rr, cy + 8 * R, cx + 3 * R, H - 12 * R, cx, H - 3.5 * R);
  g.closePath();
  g.fillStyle = color; g.fill();
  const ink = isLight(color) ? '#140058' : '#ffffff';
  g.lineWidth = (selected ? 3.2 : 2) * R; g.strokeStyle = selected ? '#00ceff' : ink; g.stroke();
  g.fillStyle = ink; g.strokeStyle = ink;
  if (label === 'house') {
    g.lineWidth = 2 * R; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(cx - 6 * R, cy); g.lineTo(cx, cy - 6 * R); g.lineTo(cx + 6 * R, cy); g.stroke();
    g.fillRect(cx - 4.2 * R, cy - 0.5 * R, 8.4 * R, 6.5 * R);
  } else if (label === 'dot') {
    g.beginPath(); g.arc(cx, cy, 4.5 * R, 0, Math.PI * 2); g.fill();
  } else {
    g.font = `800 ${(label.length > 2 ? 9 : 11) * R}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(label, cx, cy + 0.5 * R);
  }
  return c;
}

// ícone da biblioteca: círculo na cor do elemento (PON) com o desenho branco
export function badgeCanvas(name, color, selected) {
  const S = 34 * R, c = canvas(S, S), g = c.getContext('2d');
  const cx = S / 2, rad = 14.5 * R;
  g.fillStyle = 'rgba(4, 0, 30, .35)';
  g.beginPath(); g.arc(cx, cx + 1.5 * R, rad, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.arc(cx, cx, rad, 0, Math.PI * 2);
  g.fillStyle = color; g.fill();
  const ink = isLight(color) ? '#140058' : '#ffffff';
  g.lineWidth = (selected ? 3.4 : 2) * R; g.strokeStyle = selected ? '#00ceff' : ink; g.stroke();
  const def = BUILTIN[name] || BUILTIN.ponto;
  const k = (rad * 1.25) / 24; // desenho de 24 unidades ocupando ~62% do círculo
  g.save();
  g.translate(cx - 12 * k, cx - 12 * k);
  g.scale(k, k);
  g.lineWidth = 2; g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = ink; g.fillStyle = ink;
  for (const d of def.d) {
    const p = new Path2D(d);
    if (def.f) g.fill(p);
    g.stroke(p);
  }
  g.restore();
  return c;
}

// imagem própria (enviada ou do IXC) com um anel na cor do elemento, para a PON continuar visível
export function imageBadgeCanvas(img, color, selected) {
  const S = 38 * R, c = canvas(S, S), g = c.getContext('2d');
  const cx = S / 2, rad = 17 * R;
  g.beginPath(); g.arc(cx, cx, rad, 0, Math.PI * 2);
  g.fillStyle = 'rgba(255,255,255,.95)'; g.fill();
  g.lineWidth = (selected ? 4 : 3) * R; g.strokeStyle = selected ? '#00ceff' : color; g.stroke();
  const box = 25 * R;
  const k = Math.min(box / img.width, box / img.height);
  const w = img.width * k, hh = img.height * k;
  g.drawImage(img, cx - w / 2, cx - hh / 2, w, hh);
  return c;
}

export function toImageData(c) {
  const g = c.getContext('2d');
  return { width: c.width, height: c.height, data: new Uint8Array(g.getImageData(0, 0, c.width, c.height).data.buffer) };
}

// ícones do IXC: o site busca pelo próprio servidor (ixc-icons/…) para não esbarrar no bloqueio entre sites (CORS)
export function proxiedUrl(url, ixcHost) {
  if (!url) return url;
  const m = /^https?:\/\/([^/]+)\/images\/(.+)$/i.exec(url);
  if (m && ixcHost && m[1].toLowerCase() === ixcHost.toLowerCase()) return `ixc-icons/${m[2]}`;
  return url;
}

const imgCache = new Map();
export function loadImage(src) {
  if (!imgCache.has(src)) {
    imgCache.set(src, new Promise((resolve, reject) => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.decoding = 'async';
      im.onload = () => resolve(im);
      im.onerror = () => { imgCache.delete(src); reject(new Error(`não foi possível carregar o ícone ${src}`)); };
      im.src = src;
    }));
  }
  return imgCache.get(src);
}

// fonte da imagem de um ícone u:/x:
export function iconSrc(project, id, ixcHost) {
  if (id.startsWith('u:')) return project.icons?.find((i) => i.id === id.slice(2))?.data || null;
  if (id.startsWith('x:')) return proxiedUrl(id.slice(2), ixcHost);
  return null;
}

// canvas final de um ícone (assíncrono para imagens)
export async function iconCanvas(project, id, kind, color, selected, ixcHost) {
  if (id === 'pin' || id.startsWith('pin:')) return pinCanvas(color, SIGLA[id.startsWith('pin:') ? id.slice(4) : kind] || 'dot', selected);
  if (id.startsWith('b:')) return badgeCanvas(id.slice(2), color, selected);
  if (id.startsWith('3d:')) return mini3dCanvas(id.slice(3), color, selected);
  const src = iconSrc(project, id, ixcHost);
  if (!src) return badgeCanvas('ponto', color, selected);
  return plainImageCanvas(await loadImage(src), selected);
}

// prévia pequena (para o seletor de ícones)
export async function iconPreview(project, id, kind, color, ixcHost) {
  try { return (await iconCanvas(project, id, kind, color, false, ixcHost)).toDataURL('image/png'); } catch { return ''; }
}

// lê um arquivo de imagem enviado e reduz para no máximo 128 px (fica leve dentro do projeto)
export async function readIconFile(file) {
  const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
  const img = await loadImage(url);
  const k = Math.min(1, 128 / Math.max(img.width || 128, img.height || 128));
  const c = canvas(Math.max(1, Math.round((img.width || 128) * k)), Math.max(1, Math.round((img.height || 128) * k)));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

// versão síncrona (pino e biblioteca) usada quando o mapa pede a imagem
export function syncIconCanvas(id, color, selected) {
  if (id.startsWith('pin:')) return pinCanvas(color, SIGLA[id.slice(4)] || 'dot', selected);
  if (id.startsWith('b:')) return badgeCanvas(id.slice(2), color, selected);
  if (id.startsWith('3d:')) return mini3dCanvas(id.slice(3), color, selected);
  return null;
}

/* ------------------------------------------------ miniaturas 3D (sem círculo: só o objeto) ------------------------------------------------ */

export const MINI3D = {
  ceo: 'Caixa de emenda 3D',
  cto: 'CTO 16 portas (dual) 3D',
  ctosimples: 'Caixa de atendimento simples 3D',
  pop: 'POP / OLT (rack) 3D',
  splitter: 'Splitter 3D',
  armario: 'Armário 3D',
  reserva: 'Reserva técnica (rolo) 3D',
  cliente: 'Cliente (casa) 3D',
  onu: 'ONU 3D',
  poste: 'Poste 3D',
  pin: 'Marcador 3D',
};

const hexRgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
// clareia (+) ou escurece (−) uma cor
function shade(color, amt) {
  const [r, g, b] = hexRgb(color);
  const f = (v) => Math.max(0, Math.min(255, Math.round(amt >= 0 ? v + (255 - v) * amt : v * (1 + amt))));
  return `rgb(${f(r)},${f(g)},${f(b)})`;
}
function poly(g, pts, fill) {
  g.beginPath();
  pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath();
  g.fillStyle = fill;
  g.fill();
}
function hgrad(g, x0, x1, stops) {
  const gr = g.createLinearGradient(x0, 0, x1, 0);
  stops.forEach((c, i) => gr.addColorStop(i / (stops.length - 1), c));
  return gr;
}
function groundShadow(g, cx, y, rx) {
  const gr = g.createRadialGradient(cx, y, 0, cx, y, rx);
  gr.addColorStop(0, 'rgba(4,0,30,.55)');
  gr.addColorStop(1, 'rgba(4,0,30,0)');
  g.save(); g.scale(1, 0.32); g.fillStyle = gr; g.beginPath(); g.arc(cx, y / 0.32, rx, 0, Math.PI * 2); g.fill(); g.restore();
}

const DRAW3D = {
  // caixa de emenda: cúpula preta, faixa na cor da PON, flange e cabos na base
  ceo(g, color) {
    const cx = 22;
    groundShadow(g, cx, 44, 14);
    g.strokeStyle = '#111'; g.lineWidth = 2.2; g.lineCap = 'round';
    for (const dx of [-5, 0, 5]) { g.beginPath(); g.moveTo(cx + dx, 40); g.lineTo(cx + dx * 1.4, 45); g.stroke(); }
    const body = hgrad(g, cx - 9, cx + 9, ['#5a606b', '#2a2e35', '#101216']);
    g.fillStyle = hgrad(g, cx - 11, cx + 11, ['#4b515b', '#1d2026', '#0b0c0f']);
    g.beginPath(); g.ellipse(cx, 39, 11, 3.2, 0, 0, Math.PI * 2); g.fill();
    g.fillRect(cx - 11, 35.5, 22, 3.6);
    g.beginPath(); g.ellipse(cx, 35.5, 11, 3.2, 0, 0, Math.PI * 2); g.fillStyle = '#3a3f47'; g.fill();
    g.fillStyle = body;
    g.beginPath(); g.moveTo(cx - 8.5, 35); g.lineTo(cx - 8.5, 13); g.arc(cx, 13, 8.5, Math.PI, 0); g.lineTo(cx + 8.5, 35); g.ellipse(cx, 35, 8.5, 2.6, 0, 0, Math.PI); g.fill();
    // faixa da PON
    g.fillStyle = hgrad(g, cx - 8.5, cx + 8.5, [shade(color, 0.35), color, shade(color, -0.45)]);
    g.beginPath(); g.moveTo(cx - 8.5, 21); g.ellipse(cx, 21, 8.5, 2.4, 0, Math.PI, 0, true); g.lineTo(cx + 8.5, 26.5); g.ellipse(cx, 26.5, 8.5, 2.4, 0, 0, Math.PI); g.closePath(); g.fill();
    // brilho
    g.fillStyle = 'rgba(255,255,255,.28)';
    g.beginPath(); g.ellipse(cx - 4.5, 12, 1.6, 4.5, -0.25, 0, Math.PI * 2); g.fill();
    g.fillRect(cx - 6.6, 18, 1.6, 15);
  },
  // CTO de 16 portas "dual": caixa vertical de cantos arredondados na cor da PON, tampa com travas,
  // duas fileiras de 8 adaptadores SC/APC verdes embaixo e duas entradas de cabo
  cto(g, color) {
    groundShadow(g, 21, 45, 15);
    // cabos de entrada (dual)
    g.strokeStyle = '#15171c'; g.lineWidth = 2.4; g.lineCap = 'round';
    g.beginPath(); g.moveTo(17, 40); g.lineTo(15.5, 46); g.moveTo(24, 40); g.lineTo(25.5, 46); g.stroke();
    // lateral e topo (profundidade)
    poly(g, [[31, 9], [36, 5.5], [36, 35], [31, 39]], shade(color, -0.5));
    poly(g, [[12, 6], [16.5, 2.5], [33.5, 2.5], [29, 6]], shade(color, 0.3));
    poly(g, [[29, 6], [33.5, 2.5], [36, 5.5], [31, 9]], shade(color, 0.05));
    // frente arredondada
    const rr = (x, y, w, hh, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + hh, r); g.arcTo(x + w, y + hh, x, y + hh, r); g.arcTo(x, y + hh, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
    g.fillStyle = hgrad(g, 9, 31, [shade(color, 0.18), color, shade(color, -0.22)]);
    rr(9, 6, 22, 33, 3.2); g.fill();
    // tampa (painel em relevo)
    g.strokeStyle = 'rgba(0,0,0,.28)'; g.lineWidth = 0.9;
    rr(11, 8.5, 18, 20.5, 2.2); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.3)'; g.lineWidth = 0.7;
    rr(11.6, 9, 17, 19.5, 2); g.stroke();
    // etiqueta
    g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(14.5, 12, 11, 4.2);
    g.fillStyle = shade(color, -0.55); g.font = '700 3.6px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('16', 20, 14.2);
    g.fillStyle = 'rgba(0,0,0,.18)'; g.fillRect(14.5, 19, 11, 0.9); g.fillRect(14.5, 21.5, 8, 0.9);
    // travas laterais
    g.fillStyle = '#2a2e35';
    g.fillRect(7.6, 12, 1.8, 4); g.fillRect(7.6, 23, 1.8, 4);
    // painel de portas: 2 fileiras × 8 adaptadores SC/APC (verdes)
    g.fillStyle = '#1d2026'; rr(10, 30.4, 20, 7.4, 1.2); g.fill();
    for (let row = 0; row < 2; row++) for (let i = 0; i < 8; i++) {
      g.fillStyle = '#22c55e'; g.fillRect(10.9 + i * 2.38, 31.3 + row * 3.3, 1.7, 2.2);
      g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(11.4 + i * 2.38, 31.9 + row * 3.3, 0.7, 1);
    }
    // brilho na borda esquerda
    g.fillStyle = 'rgba(255,255,255,.32)'; g.fillRect(9.7, 9, 1.1, 20);
  },
  // caixa de atendimento simples: caixa em perspectiva na cor da PON, tampa e portas embaixo
  ctosimples(g, color) {
    groundShadow(g, 22, 44, 15);
    poly(g, [[9, 13], [15, 8], [35, 8], [29, 13]], shade(color, 0.35));
    poly(g, [[29, 13], [35, 8], [35, 37], [29, 42]], shade(color, -0.45));
    g.fillStyle = hgrad(g, 9, 29, [shade(color, 0.12), color, shade(color, -0.18)]);
    g.fillRect(9, 13, 20, 29);
    g.fillStyle = 'rgba(0,0,0,.28)'; g.fillRect(9, 19.5, 20, 1.2);
    poly(g, [[29, 19.5], [35, 14.5], [35, 15.7], [29, 20.7]], 'rgba(0,0,0,.28)');
    g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(12, 23.5, 14, 2); g.fillRect(12, 27, 9, 1.6);
    g.fillStyle = '#1b1e24';
    for (let i = 0; i < 4; i++) g.fillRect(10.8 + i * 4.6, 35, 3.4, 4.2);
    g.fillStyle = 'rgba(255,255,255,.3)'; g.fillRect(9.6, 13.6, 1.2, 27.6);
  },
  // POP / OLT: rack escuro com LEDs e faixa na cor
  pop(g, color) {
    groundShadow(g, 22, 44, 15);
    poly(g, [[9, 7], [15, 3], [35, 3], [29, 7]], '#4a5262');
    poly(g, [[29, 7], [35, 3], [35, 38], [29, 42]], '#15181f');
    g.fillStyle = hgrad(g, 9, 29, ['#3a4150', '#262b35', '#1a1e26']);
    g.fillRect(9, 7, 20, 35);
    g.fillStyle = color; g.fillRect(9, 7, 20, 2.4);
    for (let i = 0; i < 5; i++) {
      const y = 12 + i * 5.6;
      g.fillStyle = '#0d0f14'; g.fillRect(11, y, 16, 3.6);
      g.fillStyle = i % 2 ? '#25d366' : color; g.fillRect(12, y + 1.2, 1.6, 1.3);
      g.fillStyle = '#25d366'; g.fillRect(15, y + 1.2, 1.2, 1.3);
    }
  },
  splitter(g, color) {
    groundShadow(g, 22, 44, 14);
    const fib = ['#16a34a', '#facc15', '#f8fafc', '#2563eb', '#dc2626', '#7c3aed', '#854d0e', '#f9a8d4'];
    g.lineWidth = 1.4; g.lineCap = 'round';
    fib.forEach((c, i) => { g.strokeStyle = c; g.beginPath(); g.moveTo(30, 22 + i * 0.6); g.quadraticCurveTo(36, 22 + i, 41, 14 + i * 3.2); g.stroke(); });
    g.strokeStyle = color; g.lineWidth = 2.4; g.beginPath(); g.moveTo(3, 26); g.quadraticCurveTo(7, 24, 11, 24); g.stroke();
    poly(g, [[10, 19], [14, 16], [33, 16], [29, 19]], '#c9ced8');
    poly(g, [[29, 19], [33, 16], [33, 28], [29, 31]], '#6b7280');
    g.fillStyle = hgrad(g, 10, 29, ['#e5e7eb', '#9ca3af']); g.fillRect(10, 19, 19, 12);
    g.fillStyle = color; g.fillRect(12, 23.5, 15, 2.2);
  },
  armario(g, color) {
    groundShadow(g, 22, 44, 15);
    poly(g, [[8, 9], [14, 5], [36, 5], [30, 9]], shade(color, 0.3));
    poly(g, [[30, 9], [36, 5], [36, 37], [30, 41]], shade(color, -0.5));
    g.fillStyle = hgrad(g, 8, 30, [shade(color, 0.1), color, shade(color, -0.2)]);
    g.fillRect(8, 9, 22, 32);
    g.fillStyle = 'rgba(0,0,0,.3)'; g.fillRect(18.6, 10, 0.9, 30);
    g.fillStyle = '#e5e7eb'; g.fillRect(16, 23, 1.4, 4); g.fillRect(21, 23, 1.4, 4);
    g.fillStyle = 'rgba(0,0,0,.25)'; for (let i = 0; i < 4; i++) g.fillRect(10, 12 + i * 2, 6, 0.8);
  },
  // reserva técnica: rolo de cabo na cor da PON preso num suporte
  reserva(g, color) {
    groundShadow(g, 22, 44, 14);
    g.strokeStyle = '#6b7280'; g.lineWidth = 2; g.beginPath(); g.moveTo(22, 6); g.lineTo(22, 14); g.stroke();
    g.fillStyle = '#9ca3af'; g.fillRect(18, 4, 8, 3);
    for (let i = 3; i >= 0; i--) {
      g.lineWidth = 3.4;
      g.strokeStyle = shade(color, -0.35 + i * 0.12);
      g.beginPath(); g.ellipse(22, 26 + i * 1.6, 13 - i * 0.4, 11 - i * 0.3, 0, 0, Math.PI * 2); g.stroke();
    }
    g.lineWidth = 1.2; g.strokeStyle = 'rgba(255,255,255,.45)';
    g.beginPath(); g.ellipse(22, 26, 13, 11, 0, Math.PI * 1.05, Math.PI * 1.45); g.stroke();
  },
  // cliente: casinha com telhado na cor da PON
  cliente(g, color) {
    groundShadow(g, 22, 44, 15);
    poly(g, [[28, 26], [36, 20], [36, 36], [28, 42]], '#b9a88f');
    g.fillStyle = hgrad(g, 8, 28, ['#f3ead8', '#ddd0b8']); g.fillRect(8, 26, 20, 16);
    poly(g, [[6, 27], [18, 14], [30, 27]], shade(color, 0.05));
    poly(g, [[18, 14], [26, 8], [38, 21], [30, 27]], shade(color, -0.35));
    g.fillStyle = '#5b4636'; g.fillRect(15, 33, 5, 9);
    g.fillStyle = '#8fd3ff'; g.fillRect(22, 31, 4, 4);
  },
  onu(g, color) {
    groundShadow(g, 22, 44, 14);
    g.strokeStyle = '#2a2e35'; g.lineWidth = 2; g.lineCap = 'round';
    g.beginPath(); g.moveTo(14, 26); g.lineTo(11, 10); g.moveTo(30, 26); g.lineTo(33, 10); g.stroke();
    poly(g, [[8, 28], [13, 24], [36, 24], [31, 28]], '#ffffff');
    poly(g, [[31, 28], [36, 24], [36, 35], [31, 39]], '#c7ccd6');
    g.fillStyle = hgrad(g, 8, 31, ['#f8fafc', '#e2e6ee']); g.fillRect(8, 28, 23, 11);
    const leds = ['#25d366', '#25d366', color, '#25d366'];
    leds.forEach((c, i) => { g.fillStyle = c; g.beginPath(); g.arc(12 + i * 4.5, 33.5, 1.1, 0, Math.PI * 2); g.fill(); });
  },
  poste(g, color) {
    groundShadow(g, 22, 44, 8);
    g.fillStyle = hgrad(g, 19.5, 24.5, ['#d6d9df', '#9aa1ad', '#6b7280']); g.fillRect(19.5, 6, 5, 38);
    g.fillStyle = '#4b5563'; g.fillRect(12, 10, 20, 2.2);
    g.strokeStyle = color; g.lineWidth = 1.6; g.beginPath(); g.moveTo(6, 15); g.quadraticCurveTo(22, 19, 38, 15); g.stroke();
  },
  // marcador: pino 3D brilhante, sem texto
  pin(g, color) {
    groundShadow(g, 22, 45, 7);
    const gr = g.createRadialGradient(18, 12, 1, 22, 16, 15);
    gr.addColorStop(0, shade(color, 0.55)); gr.addColorStop(0.45, color); gr.addColorStop(1, shade(color, -0.5));
    g.fillStyle = gr;
    g.beginPath(); g.moveTo(22, 44); g.bezierCurveTo(19, 34, 10, 27, 10, 16); g.arc(22, 16, 12, Math.PI, 0); g.bezierCurveTo(34, 27, 25, 34, 22, 44); g.closePath(); g.fill();
    g.fillStyle = shade(color, -0.55); g.beginPath(); g.arc(22, 16, 4.6, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(255,255,255,.45)'; g.beginPath(); g.ellipse(17.5, 10.5, 3, 4.5, -0.6, 0, Math.PI * 2); g.fill();
  },
};

// contorno brilhante (seleção) sem círculo: desenha o objeto com um halo ciano
function glow(c) {
  const out = canvas(c.width, c.height), g = out.getContext('2d');
  g.shadowColor = '#00ceff'; g.shadowBlur = 7 * R;
  g.drawImage(c, 0, 0); g.drawImage(c, 0, 0);
  g.shadowBlur = 0; g.drawImage(c, 0, 0);
  return out;
}

export function mini3dCanvas(name, color, selected) {
  const W = 44 * R, H = 48 * R, c = canvas(W, H), g = c.getContext('2d');
  g.scale(R, R);
  g.translate(0, 1);
  (DRAW3D[name] || DRAW3D.pin)(g, color);
  return selected ? glow(c) : c;
}

// imagem própria/IXC sem círculo: só a imagem em pé sobre o ponto, com sombra no chão
export function plainImageCanvas(img, selected) {
  const W = 44 * R, H = 48 * R, c = canvas(W, H), g = c.getContext('2d');
  g.save(); g.scale(R, R); groundShadow(g, 22, 45, 10); g.restore();
  const box = 36 * R, k = Math.min(box / img.width, box / img.height);
  const w = img.width * k, hh = img.height * k;
  g.drawImage(img, W / 2 - w / 2, H - 4 * R - hh, w, hh);
  return selected ? glow(c) : c;
}
