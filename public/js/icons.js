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

export const DEFAULT_KIND_ICON = { pop: 'b:pop', ceo: 'b:ceo', cto: 'b:cto', reserva: 'b:reserva', cliente: 'b:cliente', marcador: 'pin' };
const SIGLA = { pop: 'POP', ceo: 'CEO', cto: 'CTO', reserva: 'RT', cliente: 'house', marcador: 'dot', poste: 'P' };

export function iconIdFor(project, e) {
  return e.props?.icone || project.kindIcons?.[e.kind] || DEFAULT_KIND_ICON[e.kind] || 'pin';
}
export const isAsyncIcon = (id) => id.startsWith('u:') || id.startsWith('x:');
export const anchorOf = (id) => (id === 'pin' ? 'bottom' : 'center');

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
  const src = iconSrc(project, id, ixcHost);
  if (!src) return badgeCanvas('ponto', color, selected);
  return imageBadgeCanvas(await loadImage(src), color, selected);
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
  return null;
}
