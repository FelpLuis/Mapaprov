// Equipamentos e conexões dentro do POP: OLT, DIO, switch, roteador, splitter… e as ligações entre eles
// (fusão de fibra do cabo externo no DIO, cordões ópticos, cabos de rede, DAC)
import { store, uid } from './store.js';
import { cableColor } from './render.js';
import { fiberColor, tubeOf } from './splice.js';
import { h, clear, modal, select, toast } from './ui.js';

// tipos de equipamento: campos configuráveis e como gerar as portas
export const EQUIP = {
  olt: { label: 'OLT', cor: '#2563eb', campos: { placas: 1, pon: 16, uplinks: 2 } },
  dio: { label: 'DIO', cor: '#64748b', campos: { portas: 24 } },
  switch: { label: 'Switch', cor: '#0d9488', campos: { portas: 24, sfp: 4 } },
  roteador: { label: 'Roteador', cor: '#7c3aed', campos: { portas: 8, sfp: 2 } },
  splitter: { label: 'Splitter', cor: '#f59e0b', campos: { saidas: 8 } },
  conversor: { label: 'Conversor de mídia', cor: '#db2777', campos: {} },
  outro: { label: 'Outro equipamento', cor: '#475569', campos: { portas: 4 } },
};
const CAMPO_LABEL = { placas: 'Placas (slots)', pon: 'PON por placa', uplinks: 'Uplinks', portas: 'Portas', sfp: 'Portas SFP', saidas: 'Saídas' };

// meio físico de cada porta: 'f' = fibra, 'e' = ethernet (cobre)
export function ports(eq) {
  const c = eq.campos || {};
  const out = [];
  const add = (key, label, side, meio) => out.push({ key: `e:${eq.id}:${key}`, label, side, meio });
  switch (eq.tipo) {
    case 'olt':
      // PONs voltadas para o DIO (esquerda), uplinks para o switch/roteador (direita)
      for (let s = 1; s <= (c.placas || 1); s++) for (let p = 1; p <= (c.pon || 16); p++) add(`s${s}p${p}`, `${(c.placas || 1) > 1 ? `S${s}·` : ''}PON ${p}`, 'l', 'f');
      for (let u = 1; u <= (c.uplinks || 0); u++) add(`u${u}`, `Uplink ${u}`, 'r', 'f');
      break;
    case 'dio':
      for (let p = 1; p <= (c.portas || 24); p++) { add(`t${p}`, `${p}`, 'l', 'f'); add(`f${p}`, `${p}`, 'r', 'f'); }
      break;
    case 'switch': case 'roteador':
      for (let p = 1; p <= (c.portas || 0); p++) add(`p${p}`, `Porta ${p}`, 'r', 'e');
      for (let p = 1; p <= (c.sfp || 0); p++) add(`sfp${p}`, `SFP ${p}`, 'l', 'f');
      break;
    case 'splitter':
      add('in', 'Entrada', 'l', 'f');
      for (let p = 1; p <= (c.saidas || 8); p++) add(`o${p}`, `Saída ${p}`, 'r', 'f');
      break;
    case 'conversor':
      add('fo', 'Fibra', 'l', 'f'); add('eth', 'Ethernet', 'r', 'e');
      break;
    default:
      for (let p = 1; p <= (c.portas || 4); p++) add(`p${p}`, `Porta ${p}`, 'r', 'f');
  }
  return out;
}

export const CONN = {
  fusao: { label: 'Fusão', cor: null, dash: null },
  cordao: { label: 'Cordão óptico', cor: '#fbbc04', dash: null },
  rede: { label: 'Cabo de rede', cor: '#3b82f6', dash: [6, 4] },
  dac: { label: 'DAC / AOC', cor: '#a855f7', dash: [2, 3] },
};

function popData(pop) {
  pop.props.equip ||= [];
  pop.props.conexoes ||= [];
  return pop.props;
}

export function portName(pop, key) {
  const [t, id, p] = key.split(':');
  if (t === 'c') {
    const c = store.cable(id), n = Number(p), total = c?.props.fibras || 0;
    return `${c ? c.name : '?'} ${total > 12 ? `T${tubeOf(n, total)}·` : ''}F${n} ${fiberColor(n)[0]}`;
  }
  const eq = popData(pop).equip.find((x) => x.id === id);
  if (!eq) return '?';
  if (eq.tipo === 'dio') return `${eq.nome} ${p.startsWith('t') ? 'traseira' : 'frente'} ${p.slice(1)}`;
  return `${eq.nome} ${ports(eq).find((x) => x.key === key)?.label || p}`;
}

// rastreia o caminho a partir de uma porta: segue as conexões e atravessa o DIO (traseira n ↔ frente n)
export function trace(pop, startKey) {
  const { conexoes } = popData(pop);
  const path = [startKey];
  const seen = new Set([startKey]);
  let cur = startKey;
  for (let guard = 0; guard < 50; guard++) {
    let next = null, via = null;
    const conn = conexoes.find(([a, b]) => (a === cur || b === cur) && !seen.has(a === cur ? b : a));
    if (conn) { next = conn[0] === cur ? conn[1] : conn[0]; via = conn[2]; }
    else {
      const m = /^e:([^:]+):([tf])(\d+)$/.exec(cur);
      if (m) { const other = `e:${m[1]}:${m[2] === 't' ? 'f' : 't'}${m[3]}`; if (!seen.has(other)) { next = other; via = 'interno'; } }
    }
    if (!next) break;
    path.push({ via }, next);
    seen.add(next);
    cur = next;
  }
  return path;
}

export function openPop(popId, onChange) {
  const pop = store.el(popId);
  if (!pop) return null;
  const D = popData(pop);
  let pending = null;
  let tipoConexao = 'auto';
  let destaque = new Set();
  let rastro = '';

  const diagram = h('div', { class: 'pop-grid' });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('splice-svg');
  const wrap = h('div', { class: 'splice-wrap' }, diagram, svg);
  const tools = h('div', { class: 'splice-tools' });
  const info = h('div', { class: 'fusion-list' });
  const m = modal(`Equipamentos e conexões · ${pop.name}`, h('div', null, tools, wrap, info), { wide: true, onClose: () => onChange?.() });

  const used = () => { const s = new Map(); for (const c of D.conexoes) { s.set(c[0], c); s.set(c[1], c); } return s; };
  const meio = (key) => (key.startsWith('c:') ? 'f' : ports(D.equip.find((x) => x.id === key.split(':')[1]) || {}).find((x) => x.key === key)?.meio || 'f');
  function mutate(fn) { store.checkpoint(); fn(); store.changed('props'); render(); }

  function connect(a, b) {
    let tipo = tipoConexao;
    if (tipo === 'auto') {
      if (a.startsWith('c:') || b.startsWith('c:')) tipo = 'fusao';
      else if (meio(a) === 'e' || meio(b) === 'e') tipo = 'rede';
      else tipo = 'cordao';
    }
    if (tipo === 'rede' && (meio(a) === 'f' || meio(b) === 'f') && (a.startsWith('c:') || b.startsWith('c:'))) { toast('Fibra de cabo externo só pode ser fusionada.', 'warn'); return; }
    mutate(() => D.conexoes.push([a, b, tipo]));
  }

  function onPort(key) {
    const u = used();
    if (!pending) {
      if (u.has(key)) { // mostra o caminho desta porta
        const t = trace(pop, key);
        destaque = new Set(t.filter((x) => typeof x === 'string'));
        rastro = t.map((x) => (typeof x === 'string' ? portName(pop, x) : x.via === 'interno' ? '↔' : `— ${CONN[x.via]?.label || x.via} →`)).join('  ');
        render();
        return;
      }
      pending = key; destaque = new Set(); rastro = '';
      render();
      return;
    }
    if (pending === key) { pending = null; render(); return; }
    if (u.has(key)) { toast('Essa porta já está conectada. Remova a conexão na lista abaixo para trocar.', 'warn'); return; }
    const a = pending;
    pending = null;
    connect(a, key);
  }

  function port(p, extra = '') {
    const u = used();
    const c = u.get(p.key);
    const cor = c ? (CONN[c[2]]?.cor || '#16a34a') : (p.meio === 'e' ? '#93c5fd' : '#94a3b8');
    return h('button', {
      class: `port ${p.side === 'l' ? '' : 'right'}${c ? ' used' : ''}${pending === p.key ? ' pending' : ''}${destaque.has(p.key) ? ' trace' : ''} ${extra}`,
      dataset: { key: p.key, side: p.side },
      title: c ? `Ligado a ${portName(pop, c[0] === p.key ? c[1] : c[0])} (${CONN[c[2]]?.label}) — clique para ver o caminho` : 'Clique para iniciar/concluir uma conexão',
      onclick: () => onPort(p.key),
    }, h('i', { style: { background: cor, borderRadius: p.meio === 'e' ? '3px' : '50%' } }), p.label);
  }

  function cableBlock(c) {
    const total = Number(c.props.fibras) || 1;
    const rows = [];
    for (let n = 1; n <= total; n++) {
      const el = port({ key: `c:${c.id}:${n}`, label: `${total > 12 ? `T${tubeOf(n, total)}·` : ''}F${n}`, side: 'r', meio: 'f' });
      el.querySelector('i').style.background = fiberColor(n)[1]; // cor ABNT da fibra
      rows.push(el);
    }
    return h('div', { class: 'cable-block', style: { borderLeft: `4px solid ${cableColor(c)}` } },
      h('div', { class: 'cable-head' }, h('b', null, c.name), h('small', null, `${total} FO · cabo externo`)), ...rows);
  }

  function equipBlock(eq) {
    const def = EQUIP[eq.tipo] || EQUIP.outro;
    const ps = ports(eq);
    const head = h('div', { class: 'cable-head', style: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
      h('div', null, h('b', null, eq.nome), h('br'), h('small', null, `${def.label}${eq.modelo ? ` · ${eq.modelo}` : ''}`)),
      h('div', { class: 'row', style: { gap: '4px' } },
        h('button', { class: 'btn xs', title: 'Renomear / modelo', onclick: () => {
          const n = prompt('Nome do equipamento', eq.nome); if (n == null) return;
          const mo = prompt('Modelo (opcional)', eq.modelo || ''); mutate(() => { eq.nome = n.trim() || eq.nome; eq.modelo = (mo || '').trim(); });
        } }, '✎'),
        h('button', { class: 'btn xs', title: 'Remover equipamento', onclick: () => {
          if (!confirm(`Remover ${eq.nome} e as conexões dele?`)) return;
          mutate(() => { D.equip = D.equip.filter((x) => x !== eq); D.conexoes = D.conexoes.filter(([a, b]) => !a.startsWith(`e:${eq.id}:`) && !b.startsWith(`e:${eq.id}:`)); });
        } }, '✕')));
    let body;
    if (eq.tipo === 'dio') {
      const n = eq.campos.portas || 24;
      body = h('div', { class: 'dio-rows' }, h('div', { class: 'dio-cap' }, h('small', null, 'traseira'), h('small', null, 'frente')),
        ...Array.from({ length: n }, (_, i) => h('div', { class: 'dio-row' }, port(ps[i * 2]), port(ps[i * 2 + 1]))));
    } else {
      const L = ps.filter((p) => p.side === 'l'), R = ps.filter((p) => p.side === 'r');
      body = h('div', { class: 'split-body' }, h('div', { class: 'split-outs' }, L.map((p) => port(p))), h('div', { class: 'split-outs' }, R.map((p) => port(p))));
    }
    return h('div', { class: 'cable-block equip', style: { borderTop: `4px solid ${def.cor}` } }, head, body);
  }

  function addForm() {
    let tipo = 'olt';
    const nome = h('input', { type: 'text', placeholder: 'Nome (ex.: OLT-01)', style: 'width:150px' });
    const camposBox = h('span', { class: 'row', style: { gap: '6px' } });
    let vals = {};
    const renderCampos = () => {
      vals = { ...EQUIP[tipo].campos };
      clear(camposBox, Object.entries(vals).map(([k, v]) => h('label', { class: 'row', style: { gap: '4px' } }, CAMPO_LABEL[k] || k,
        h('input', { type: 'number', min: 0, max: 288, value: v, style: 'width:64px', onchange: (e) => { vals[k] = Number(e.target.value); } }))));
    };
    renderCampos();
    return [h('span', null, 'Adicionar '), select(Object.entries(EQUIP).map(([k, d]) => [k, d.label]), tipo, (v) => { tipo = v; renderCampos(); }), nome, camposBox,
      h('button', { class: 'btn primary', onclick: () => {
        const n = D.equip.filter((x) => x.tipo === tipo).length + 1;
        mutate(() => D.equip.push({ id: uid('q'), tipo, nome: nome.value.trim() || `${EQUIP[tipo].label}-${String(n).padStart(2, '0')}`, modelo: '', campos: { ...vals } }));
      } }, '+ Equipamento')];
  }

  function render() {
    const cables = store.cablesAt(pop.id);
    const by = (t) => D.equip.filter((e) => e.tipo === t);
    const outros = D.equip.filter((e) => !['dio', 'olt'].includes(e.tipo));
    clear(diagram,
      h('div', { class: 'col' }, h('h5', null, `Cabos que chegam (${cables.length})`), cables.length ? cables.map(cableBlock) : h('p', { class: 'muted' }, 'Nenhum cabo ligado ao POP. Use "Conectar cabo" no painel do POP.')),
      h('div', { class: 'col' }, h('h5', null, 'DIO'), by('dio').map(equipBlock)),
      h('div', { class: 'col' }, h('h5', null, 'OLT'), by('olt').map(equipBlock)),
      h('div', { class: 'col' }, h('h5', null, 'Switch, roteador e outros'), outros.map(equipBlock)));
    clear(tools, ...addForm(), h('span', { class: 'sep' }),
      h('span', null, 'Próxima conexão: '), select([['auto', 'Automático'], ...Object.entries(CONN).map(([k, d]) => [k, d.label])], tipoConexao, (v) => { tipoConexao = v; }),
      h('span', { class: 'grow' }),
      h('span', { class: 'muted' }, pending ? `Selecionada: ${portName(pop, pending)} — clique no destino` : 'Clique numa porta e depois na outra para conectar. Clique numa porta ligada para ver o caminho.'));
    const cnt = Object.fromEntries(Object.keys(CONN).map((k) => [k, D.conexoes.filter((c) => c[2] === k).length]));
    clear(info,
      rastro ? h('div', { class: 'hint', style: { marginBottom: '8px' } }, h('b', null, 'Caminho: '), rastro) : null,
      h('h4', null, `Conexões (${D.conexoes.length}) · ${Object.entries(cnt).filter(([, n]) => n).map(([k, n]) => `${n} ${CONN[k].label.toLowerCase()}`).join(', ') || 'nenhuma'}`),
      D.conexoes.length ? h('table', null, h('tbody', null, D.conexoes.map((c, i) => h('tr', null,
        h('td', null, i + 1), h('td', null, portName(pop, c[0])), h('td', null, h('span', { class: 'badge', style: { borderColor: CONN[c[2]]?.cor || '#16a34a' } }, CONN[c[2]]?.label || c[2])), h('td', null, portName(pop, c[1])),
        h('td', null, h('button', { class: 'btn xs', onclick: () => mutate(() => D.conexoes.splice(i, 1)) }, 'remover')))))) : h('p', { class: 'muted' }, 'Nenhuma conexão ainda.'));
    requestAnimationFrame(drawLines);
  }

  function drawLines() {
    const r0 = wrap.getBoundingClientRect();
    svg.setAttribute('width', wrap.scrollWidth);
    svg.setAttribute('height', wrap.scrollHeight);
    svg.replaceChildren();
    const anchor = (key) => {
      const el = diagram.querySelector(`[data-key="${CSS.escape(key)}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const left = el.dataset.side === 'l';
      return { x: (left ? r.left : r.right) - r0.left + wrap.scrollLeft, y: r.top + r.height / 2 - r0.top + wrap.scrollTop, dir: left ? -1 : 1 };
    };
    for (const [a, b, tipo] of D.conexoes) {
      const p = anchor(a), q = anchor(b);
      if (!p || !q) continue;
      const cor = CONN[tipo]?.cor || (a.startsWith('c:') ? fiberColor(Number(a.split(':')[2]))[1] : b.startsWith('c:') ? fiberColor(Number(b.split(':')[2]))[1] : '#16a34a');
      const dx = Math.max(40, Math.abs(q.x - p.x) / 2);
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M${p.x},${p.y} C${p.x + dx * p.dir},${p.y} ${q.x + dx * q.dir},${q.y} ${q.x},${q.y}`);
      path.setAttribute('stroke', cor);
      path.setAttribute('class', `fusion-line${destaque.has(a) && destaque.has(b) ? ' hl' : ''}`);
      if (CONN[tipo]?.dash) path.setAttribute('stroke-dasharray', CONN[tipo].dash.join(' '));
      svg.appendChild(path);
    }
  }

  wrap.addEventListener('scroll', drawLines);
  window.addEventListener('resize', drawLines);
  render();
  return m;
}

// resumo para materiais: equipamentos por tipo/modelo e quantidade de cordões/cabos de rede
export function popMaterials(project) {
  const eq = {}, cx = {};
  for (const e of project.elements) {
    if (!Array.isArray(e.props?.equip)) continue;
    for (const q of e.props.equip) { const k = `${EQUIP[q.tipo]?.label || q.tipo}${q.modelo ? ` ${q.modelo}` : ''}`; eq[k] = (eq[k] || 0) + 1; }
    for (const c of e.props.conexoes || []) if (c[2] !== 'fusao') cx[c[2]] = (cx[c[2]] || 0) + 1;
  }
  return { eq, cx };
}
