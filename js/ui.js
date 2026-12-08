import { assemble, disassemble, MNEMONICS, PREDEFINED } from './assembler.js';
import { PIC16 } from './cpu.js';
import { EXAMPLES } from './examples.js';
import { STRINGS } from './i18n.js';

const $ = (id) => document.getElementById(id);
const els = {
  source: $('source'), highlight: $('highlight'), gutter: $('gutter'), editor: $('editor'),
  run: $('btnRun'), step: $('btnStep'), reset: $('btnReset'), speed: $('speed'), example: $('example'),
  state: $('state'), time: $('time'), cycles: $('cycles'), instr: $('instr'), fileName: $('fileName'), sizeInfo: $('sizeInfo'),
  regW: $('regW'), regWbin: $('regWbin'), regPC: $('regPC'), regPCinstr: $('regPCinstr'), flags: $('flags'),
  stack: $('stack'), depth: $('depth'), watch: $('watch'), ram: $('ram'), messages: $('messages'), leds: $('leds'),
  lampR: $('lampR'), lampY: $('lampY'), lampG: $('lampG'), lang: $('lang'),
};

const SFR_NAMES = { 0x00: 'INDF', 0x01: 'TMR0', 0x02: 'PCL', 0x03: 'STATUS', 0x04: 'FSR', 0x05: 'PORTA', 0x06: 'PORTB', 0x08: 'EEDATA', 0x09: 'EEADR', 0x0A: 'PCLATH', 0x0B: 'INTCON', 0x81: 'OPTION', 0x85: 'TRISA', 0x86: 'TRISB', 0x88: 'EECON1' };
const RAM_VIEW = [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x0A, 0x0B, 0x81, 0x85, 0x86, ...Array.from({ length: 0x50 - 0x0C }, (_, i) => 0x0C + i)];
const FLAG_NAMES = ['IRP', 'RP1', 'RP0', 'TO', 'PD', 'Z', 'DC', 'C'];

const state = {
  lang: localStorage.getItem('pic16lab-lang') || ((navigator.language || 'en').startsWith('es') ? 'es' : 'en'),
  example: null,
  edits: {},
  asm: null,
  cpu: new PIC16(),
  running: false,
  breakpoints: new Set(),
  status: 'ready',
  events: [],
  prevRam: new Uint8Array(256),
  lastLine: -1,
};

const t = (k, vars = {}) => (STRINGS[state.lang][k] || k).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? '');
const hex = (n, w = 2) => '0x' + n.toString(16).toUpperCase().padStart(w, '0');
const bin8 = (n) => n.toString(2).padStart(8, '0').replace(/(\d{4})/, '$1 ');

/* ---------- i18n ---------- */
function applyLang() {
  document.documentElement.lang = state.lang;
  document.title = t('title');
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  els.lang.textContent = t('lang');
  renderMessages(); renderStatus(); renderWatch();
}

/* ---------- editor ---------- */
const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function highlightLine(line) {
  const sc = line.indexOf(';');
  const code = sc >= 0 ? line.slice(0, sc) : line;
  const cmt = sc >= 0 ? line.slice(sc) : '';
  let html = '';
  const re = /(\s+)|([^\s,]+)|(,)/g; let m; let first = true; let col0 = /^\S/.test(code);
  while ((m = re.exec(code))) {
    if (m[1]) { html += m[1]; continue; }
    if (m[3]) { html += ','; continue; }
    const tok = m[2]; const up = tok.toUpperCase();
    let cls = '';
    if (MNEMONICS.has(up)) cls = 't-kw';
    else if (['EQU', 'ORG', 'END', 'LIST', 'INCLUDE', '#INCLUDE', '__CONFIG', 'CBLOCK', 'ENDC', 'RADIX'].includes(up)) cls = 't-dir';
    else if (/^(\.\d+|[dDhHbBoO]'[0-9a-fA-F]+'|0[xX][0-9a-fA-F]+|\d[0-9a-fA-F]*[hH]?)$/.test(tok)) cls = 't-num';
    else if (first && col0) cls = 't-lbl';
    else if (PREDEFINED[up] !== undefined) cls = 't-reg';
    html += cls ? `<span class="${cls}">${escapeHtml(tok)}</span>` : escapeHtml(tok);
    first = false;
  }
  if (cmt) html += `<span class="t-cmt">${escapeHtml(cmt)}</span>`;
  return html || ' ';
}

function renderEditor() {
  const lines = els.source.value.split('\n');
  const errLines = new Set((state.asm ? state.asm.errors : []).map((e) => e.line));
  const cur = currentLine();
  els.highlight.innerHTML = lines.map((l, i) => `<span class="hl-line${i === cur ? ' cur' : ''}${errLines.has(i) ? ' err' : ''}" data-l="${i}">${highlightLine(l)}</span>`).join('');
  els.gutter.innerHTML = lines.map((_, i) => {
    const addr = state.asm && state.asm.lineToAddr[i];
    const word = addr !== undefined && state.asm ? state.asm.memory[addr] : null;
    return `<div class="gl${state.breakpoints.has(i) ? ' has-bp' : ''}${i === cur ? ' cur' : ''}${errLines.has(i) ? ' err' : ''}" data-l="${i}"><span class="bp"></span><span class="n">${i + 1}</span><span class="a">${addr !== undefined ? hex(addr, 3).slice(2) : ''}</span><span class="o">${word !== null ? word.toString(16).toUpperCase().padStart(4, '0') : ''}</span></div>`;
  }).join('');
  state.lastLine = cur;
}

function moveCurrentLine() {
  const cur = currentLine();
  if (cur === state.lastLine) return;
  [els.highlight, els.gutter].forEach((root) => {
    const old = root.querySelector('.cur'); if (old) old.classList.remove('cur');
    const nu = root.querySelector(`[data-l="${cur}"]`); if (nu) nu.classList.add('cur');
  });
  state.lastLine = cur;
  if (cur >= 0) {
    const lh = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--lh')) || 22;
    const y = 12 + cur * lh; const box = els.editor;
    if (y < box.scrollTop + lh || y > box.scrollTop + box.clientHeight - lh * 2) box.scrollTop = Math.max(0, y - box.clientHeight / 2);
  }
}

function currentLine() {
  if (!state.asm || state.asm.errors.length) return -1;
  const l = state.asm.addrToLine[state.cpu.pc];
  return l === undefined ? -1 : l;
}

/* ---------- ensamblado ---------- */
function build({ keepRunning = false } = {}) {
  state.asm = assemble(els.source.value);
  if (!keepRunning) stop();
  state.cpu.load(state.asm.memory);
  state.events = []; state.prevRam = new Uint8Array(256);
  state.status = state.asm.errors.length ? 'error' : 'ready';
  els.sizeInfo.textContent = `${state.asm.size} ${t('words')} ${t('of')} 1024`;
  renderAll(true);
}

let buildTimer = null;
function scheduleBuild() { clearTimeout(buildTimer); buildTimer = setTimeout(() => build(), 280); }

function loadExample(key) {
  stop();
  if (state.example) state.edits[state.example] = els.source.value;
  state.example = key;
  const ex = EXAMPLES[key];
  els.source.value = state.edits[key] ?? ex.src;
  els.fileName.textContent = ex.file;
  state.breakpoints.clear();
  els.editor.scrollTop = 0;
  build();
}

/* ---------- ejecución ---------- */
function stepOnce() {
  if (state.status === 'error') return;
  const cpu = state.cpu;
  cpu.step();
  collectEvents();
  if (cpu.sleeping) { state.status = 'sleep'; stop(false); }
}

function collectEvents() {
  const cpu = state.cpu;
  if (cpu.events.length) {
    cpu.events.forEach((e) => { if (!state.events.find((x) => x.type === e.type)) state.events.push(e); });
    cpu.events = [];
    renderMessages();
  }
}

let raf = null; let lastTs = 0; let budget = 0;
function speedValue() { const v = els.speed.value; return v === 'real' ? 1e6 : v === 'max' ? Infinity : Number(v); }

function loop(ts) {
  if (!state.running) return;
  const dt = Math.min(1000, ts - (lastTs || ts)); lastTs = ts; // si el navegador da pocos cuadros, se recupera el tiempo
  const sp = speedValue();
  const cpu = state.cpu;
  const t0 = performance.now();
  let hitBp = false;
  if (sp === Infinity) {
    let n = 0;
    while (performance.now() - t0 < 12) {
      for (let i = 0; i < 2000; i++) { cpu.step(); n++; if (state.breakpoints.size && state.breakpoints.has(state.asm.addrToLine[cpu.pc])) { hitBp = true; break; } if (cpu.sleeping) break; }
      if (hitBp || cpu.sleeping) break;
    }
  } else if (sp >= 1e5) {
    budget += (dt / 1000) * sp;
    while (budget > 0 && performance.now() - t0 < 14) {
      budget -= cpu.step();
      if (state.breakpoints.size && state.breakpoints.has(state.asm.addrToLine[cpu.pc])) { hitBp = true; break; }
      if (cpu.sleeping) break;
    }
    if (budget > sp) budget = sp; // como máximo 1 s de atraso acumulado
  } else {
    budget += (dt / 1000) * sp; // instrucciones por segundo
    while (budget >= 1) {
      budget -= 1; cpu.step();
      if (state.breakpoints.size && state.breakpoints.has(state.asm.addrToLine[cpu.pc])) { hitBp = true; break; }
      if (cpu.sleeping) break;
    }
  }
  collectEvents();
  if (cpu.sleeping) { state.status = 'sleep'; stop(false); }
  if (hitBp) { state.status = 'break'; stop(false); }
  renderAll(false);
  if (state.running) raf = requestAnimationFrame(loop);
}

function start() {
  if (state.status === 'error' || state.running) return;
  state.running = true; state.status = 'running'; lastTs = 0; budget = 0;
  // Si arrancamos parados sobre un breakpoint, ejecutar esa instrucción primero
  if (state.breakpoints.has(currentLine())) stepOnce();
  els.run.classList.add('running');
  els.run.querySelector('span').dataset.i18n = 'pause'; els.run.querySelector('span').textContent = t('pause');
  els.run.querySelector('svg').innerHTML = '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>';
  raf = requestAnimationFrame(loop);
}

function stop(setPaused = true) {
  if (!state.running) return;
  state.running = false; cancelAnimationFrame(raf);
  if (setPaused && state.status === 'running') state.status = 'paused';
  els.run.classList.remove('running');
  els.run.querySelector('span').dataset.i18n = 'run'; els.run.querySelector('span').textContent = t('run');
  els.run.querySelector('svg').innerHTML = '<path d="M7 5l12 7-12 7z"/>';
  renderAll(true);
}

/* ---------- render ---------- */
function fmtTime(cycles) {
  const us = cycles; // 1 ciclo = 1 µs a 4 MHz
  if (us < 1000) return `${us} µs`;
  if (us < 1e6) return `${(us / 1000).toFixed(3)} ms`;
  return `${(us / 1e6).toFixed(4)} s`;
}

function renderStatus() {
  const map = { ready: ['stateReady', ''], running: ['stateRunning', 'run'], paused: ['statePaused', ''], break: ['stateBreak', 'brk'], error: ['stateError', 'err'], sleep: ['stateSleep', 'brk'] };
  const [k, cls] = map[state.status] || map.ready;
  els.state.textContent = t(k); els.state.className = `pill ${cls}`;
  els.run.disabled = state.status === 'error'; els.step.disabled = state.status === 'error' || state.running;
}

function renderCpu(full) {
  const cpu = state.cpu;
  els.time.textContent = fmtTime(cpu.cycles);
  els.cycles.textContent = cpu.cycles.toLocaleString(state.lang === 'es' ? 'es-AR' : 'en-US');
  els.instr.textContent = cpu.instructions.toLocaleString(state.lang === 'es' ? 'es-AR' : 'en-US');
  els.regW.textContent = hex(cpu.w); els.regWbin.textContent = `${bin8(cpu.w)} · ${cpu.w}`;
  els.regPC.textContent = hex(cpu.pc, 3); els.regPCinstr.textContent = disassemble(cpu.program[cpu.pc]);
  const st = cpu.ram[0x03];
  if (full || !els.flags.children.length) els.flags.innerHTML = FLAG_NAMES.map((n) => `<div class="flag"><small>${n}</small><b>0</b></div>`).join('');
  [...els.flags.children].forEach((el, i) => { const on = (st >> (7 - i)) & 1; el.classList.toggle('on', !!on); el.lastChild.textContent = on; });
  // pila
  if (full || !els.stack.children.length) els.stack.innerHTML = Array.from({ length: 8 }, () => '<li><span></span><b></b></li>').join('');
  const depth = cpu.depth;
  [...els.stack.children].forEach((li, i) => {
    const idx = (cpu.sp - 1 - i + 16) & 7; const live = i < depth;
    li.className = `${live ? 'live' : ''}${i === 0 && live ? ' top' : ''}`;
    li.firstChild.textContent = `${i}`; li.lastChild.textContent = live ? hex(cpu.stack[idx], 3) : '—';
  });
  els.depth.textContent = `${t('depth')} ${depth}/8`;
  // LEDs
  const pb = cpu.portB();
  if (!els.leds.children.length) els.leds.innerHTML = Array.from({ length: 8 }, (_, i) => `<div class="led"><i></i><span>RB${i}</span></div>`).join('');
  [...els.leds.children].forEach((el, i) => { el.classList.toggle('on', pb[i] === 1); el.classList.toggle('in', pb[i] === null); el.title = pb[i] === null ? t('input') : ''; });
  els.lampR.classList.toggle('on', pb[0] === 1); els.lampY.classList.toggle('on', pb[1] === 1); els.lampG.classList.toggle('on', pb[2] === 1);
}

function userNameFor(addr) {
  if (!state.asm) return null;
  const e = Object.entries(state.asm.symbols).find(([n, v]) => v === addr && !(n.toUpperCase() in PREDEFINED));
  return e ? e[0] : null;
}

function renderRam(full) {
  const cpu = state.cpu;
  if (full || !els.ram.children.length) {
    els.ram.innerHTML = RAM_VIEW.map((a) => {
      const sfr = SFR_NAMES[a]; const user = userNameFor(a);
      return `<div class="cell ${sfr ? 'sfr' : ''} ${user ? 'user' : ''}" title="${hex(a)}${user ? ' · ' + user : ''}"><small>${user || sfr || hex(a).slice(2)}</small><b>00</b></div>`;
    }).join('');
  }
  const cells = els.ram.children;
  RAM_VIEW.forEach((a, i) => {
    const v = a === 0x02 ? cpu.pc & 0xFF : cpu.read(a);
    const cell = cells[i];
    const txt = v.toString(16).toUpperCase().padStart(2, '0');
    if (cell.lastChild.textContent !== txt) {
      cell.lastChild.textContent = txt;
      if (!full && !state.running) { cell.classList.remove('flash'); void cell.offsetWidth; cell.classList.add('flash'); }
    }
    cell.classList.toggle('nz', v !== 0);
  });
}

function renderWatch() {
  if (!state.asm) return;
  const vars = Object.entries(state.asm.symbols).filter(([n, v]) => v >= 0x0C && v <= 0x7F && !(n.toUpperCase() in PREDEFINED));
  if (!vars.length) { els.watch.innerHTML = `<p class="empty">${t('noVars')}</p>`; return; }
  els.watch.innerHTML = vars.map(([n, a]) => {
    const v = state.cpu.read(a);
    return `<div class="var"><span class="name">${escapeHtml(n)}</span><span class="val">${hex(v)}</span><span class="addr">${hex(a)}</span><span class="dec">${v} · ${bin8(v)}</span></div>`;
  }).join('');
}

function renderMessages() {
  const items = [];
  if (state.example === 'retardos') items.push({ cls: 'info', tag: 'ℹ', text: t('fragNote') });
  if (state.asm) {
    state.asm.errors.forEach((e) => items.push({ cls: 'error', tag: `${t('errLine')} ${e.line + 1}`, text: e.key ? t(e.key, { arg: e.arg }) : e.msg, line: e.line }));
    state.asm.warnings.forEach((w) => items.push({ cls: 'warn', tag: `${t('errLine')} ${w.line + 1}`, text: w.key ? t(w.key, { arg: w.arg }) : w.msg, line: w.line }));
  }
  state.events.forEach((e) => {
    const key = { stackOverflow: 'evStackOverflow', stackUnderflow: 'evStackUnderflow', erased: 'evErased' }[e.type];
    items.push({ cls: 'warn', tag: '⚠', text: t(key, { pc: e.pc.toString(16).toUpperCase().padStart(3, '0') }) });
  });
  if (!items.length) items.push({ cls: 'ok', tag: '✓', text: t('noMessages') });
  els.messages.innerHTML = items.map((m) => `<li class="${m.cls}"${m.line !== undefined ? ` data-line="${m.line}"` : ''}><b>${escapeHtml(m.tag)}</b><span>${escapeHtml(m.text)}</span></li>`).join('');
}

let lastWatch = 0;
function renderAll(full) {
  renderStatus();
  renderCpu(full);
  renderRam(full);
  const now = performance.now();
  if (full || !state.running || now - lastWatch > 120) { renderWatch(); lastWatch = now; }
  if (full) { renderEditor(); renderMessages(); } else moveCurrentLine();
}

/* ---------- eventos ---------- */
els.source.addEventListener('input', () => { stop(); renderEditor(); scheduleBuild(); });
els.source.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') { e.preventDefault(); const s = els.source.selectionStart; const v = els.source.value; els.source.value = v.slice(0, s) + '\t' + v.slice(els.source.selectionEnd); els.source.selectionStart = els.source.selectionEnd = s + 1; els.source.dispatchEvent(new Event('input')); }
});
els.gutter.addEventListener('click', (e) => {
  const gl = e.target.closest('.gl'); if (!gl) return;
  const l = Number(gl.dataset.l);
  if (state.breakpoints.has(l)) state.breakpoints.delete(l); else state.breakpoints.add(l);
  gl.classList.toggle('has-bp');
});
els.messages.addEventListener('click', (e) => {
  const li = e.target.closest('li[data-line]'); if (!li) return;
  const l = Number(li.dataset.line); const lines = els.source.value.split('\n');
  const pos = lines.slice(0, l).reduce((a, s) => a + s.length + 1, 0);
  els.source.focus(); els.source.setSelectionRange(pos, pos + lines[l].length);
  const lh = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--lh')) || 22;
  els.editor.scrollTop = Math.max(0, 12 + l * lh - els.editor.clientHeight / 2);
});
els.run.addEventListener('click', () => (state.running ? stop() : start()));
els.step.addEventListener('click', () => { if (state.running) return; stepOnce(); if (state.status !== 'sleep') state.status = 'paused'; renderAll(false); });
els.reset.addEventListener('click', () => { stop(); state.cpu.reset(); state.events = []; state.status = state.asm && state.asm.errors.length ? 'error' : 'ready'; renderAll(true); els.editor.scrollTop = 0; });
els.example.addEventListener('change', () => loadExample(els.example.value));
els.speed.addEventListener('change', () => { budget = 0; });
els.lang.addEventListener('click', () => { state.lang = state.lang === 'en' ? 'es' : 'en'; localStorage.setItem('pic16lab-lang', state.lang); applyLang(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key === 'Enter')) { e.preventDefault(); state.running ? stop() : start(); }
  if (e.key === 'F10') { e.preventDefault(); els.step.click(); }
});

/* ---------- inicio ---------- */
applyLang();
loadExample('semaforo_completo');
