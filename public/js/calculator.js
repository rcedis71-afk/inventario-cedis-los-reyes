// Calculadora integrada: suma, resta, multiplicación y división, sin conexión
// y sin dependencias. En el conteo puede pasar el resultado al campo de cantidad;
// en el administrador permite copiar el resultado.

const OPS = { '+': 1, '−': 1, '-': 1, '×': 2, '*': 2, '÷': 2, '/': 2 };
const SHOW = { '+': '+', '-': '−', '−': '−', '*': '×', '×': '×', '/': '÷', '÷': '÷' };

function tokenize(expr) {
  const tokens = [];
  let number = '';
  for (const ch of String(expr)) {
    if (/[0-9.]/.test(ch)) { number += ch; continue; }
    if (number) { tokens.push(number); number = ''; }
    if (ch === ' ') continue;
    if (OPS[ch]) tokens.push(ch);
    else if (ch === '(' || ch === ')') tokens.push(ch);
    else throw new Error('Expresión no válida');
  }
  if (number) tokens.push(number);
  return tokens;
}

/** Evalúa con precedencia (× y ÷ antes que + y −). Devuelve número o lanza error. */
export function evaluate(expr) {
  const tokens = tokenize(expr);
  if (!tokens.length) return null;
  const output = [];
  const stack = [];
  let prev = null;
  for (let token of tokens) {
    if (/^[0-9.]+$/.test(token)) {
      if ((token.match(/\./g) || []).length > 1) throw new Error('Número no válido');
      output.push(Number(token));
    } else if (OPS[token]) {
      // Signo negativo al inicio o después de otro operador u "(".
      if (token === '-' || token === '−') {
        if (prev == null || OPS[prev] || prev === '(') output.push(0);
      }
      while (stack.length && OPS[stack[stack.length - 1]] && OPS[stack[stack.length - 1]] >= OPS[token]) {
        output.push(stack.pop());
      }
      stack.push(token);
    } else if (token === '(') stack.push(token);
    else if (token === ')') {
      while (stack.length && stack[stack.length - 1] !== '(') output.push(stack.pop());
      if (!stack.length) throw new Error('Paréntesis no válido');
      stack.pop();
    }
    prev = token;
  }
  while (stack.length) {
    const op = stack.pop();
    if (op === '(') throw new Error('Paréntesis no válido');
    output.push(op);
  }
  const calc = [];
  for (const token of output) {
    if (typeof token === 'number') { calc.push(token); continue; }
    const b = calc.pop();
    const a = calc.pop();
    if (a === undefined || b === undefined) throw new Error('Falta un número');
    if ((token === '÷' || token === '/') && b === 0) throw new Error('No se puede dividir entre cero');
    calc.push(token === '+' ? a + b : (token === '-' || token === '−') ? a - b
      : (token === '×' || token === '*') ? a * b : a / b);
  }
  if (calc.length !== 1 || !Number.isFinite(calc[0])) throw new Error('Expresión incompleta');
  return Math.round(calc[0] * 1e6) / 1e6;
}

export function formatNumber(value) {
  if (value == null) return '';
  return Number(value).toLocaleString('es-MX', { maximumFractionDigits: 3, useGrouping: false });
}

let box = null;
let state = { expr: '', result: null, done: false, error: '', target: null, mode: 'copy' };

function pretty(expr) {
  return String(expr).replace(/[*/-]/g, (ch) => SHOW[ch]).replace(/([+−×÷])/g, ' $1 ').replace(/\s+/g, ' ').trim();
}

function compute() {
  const expr = state.expr.replace(/[+−×÷-]+$/, '');
  if (!expr) { state.result = null; state.error = ''; return; }
  try {
    state.result = evaluate(expr);
    state.error = '';
  } catch (error) {
    state.result = null;
    state.error = error.message;
  }
}

function paint() {
  if (!box) return;
  compute();
  const display = box.querySelector('.calc-expr');
  const live = box.querySelector('.calc-live');
  display.textContent = state.expr ? pretty(state.expr) : '0';
  if (state.done && state.result != null) live.textContent = `= ${formatNumber(state.result)}`;
  else if (state.error && state.done) live.textContent = state.error;
  else if (state.result != null && /[+−×÷-]/.test(state.expr.slice(0, -1))) live.textContent = `= ${formatNumber(state.result)}`;
  else live.textContent = '';
  const use = box.querySelector('[data-calc-use]');
  if (use) use.disabled = state.result == null;
  const copy = box.querySelector('[data-calc-copy]');
  if (copy) copy.disabled = state.result == null;
}

function press(key) {
  if (key === 'C') { state.expr = ''; state.done = false; paint(); return; }
  if (key === '⌫') {
    state.expr = state.expr.slice(0, -1);
    state.done = false;
    paint();
    return;
  }
  if (key === '=') {
    compute();
    if (state.result != null) {
      state.expr = String(state.result);
      state.done = true;
    } else state.done = true;
    paint();
    return;
  }
  if (state.done && /[0-9.]/.test(key)) state.expr = '';
  state.done = false;
  const last = state.expr.slice(-1);
  if (OPS[key]) {
    if (!state.expr && key !== '-') return;
    if (OPS[last]) state.expr = state.expr.slice(0, -1);
  }
  if (key === '.') {
    const current = state.expr.split(/[+−×÷()-]/).pop();
    if (current.includes('.')) return;
    if (!current) state.expr += '0';
  }
  state.expr += key;
  paint();
}

function close() {
  if (box) box.hidden = true;
}

async function copyResult() {
  if (state.result == null) return;
  const text = formatNumber(state.result);
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const temp = document.createElement('textarea');
    temp.value = text;
    document.body.appendChild(temp);
    temp.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    temp.remove();
  }
  const note = box.querySelector('.calc-note');
  note.textContent = ok ? `Resultado copiado: ${text}` : `Resultado: ${text}`;
}

function useResult() {
  compute();
  if (state.result == null) return;
  const target = typeof state.target === 'function' ? state.target() : state.target;
  if (target) {
    target.value = formatNumber(state.result);
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    try { target.focus({ preventScroll: true }); } catch { target.focus(); }
  }
  close();
}

function build() {
  box = document.createElement('div');
  box.id = 'dlgCalc';
  box.className = 'modal calc-modal';
  box.hidden = true;
  const keys = ['C', '⌫', '÷', '×', '7', '8', '9', '−', '4', '5', '6', '+', '1', '2', '3', '=', '0', '.', ];
  box.innerHTML = `<div class="sheet calc-sheet" role="dialog" aria-label="Calculadora">
      <div class="calc-head"><h2>Calculadora</h2><button type="button" class="calc-close" data-calc-close aria-label="Cerrar">✕</button></div>
      <div class="calc-screen"><div class="calc-expr">0</div><div class="calc-live"></div></div>
      <div class="calc-keys">${keys.map((key) => `<button type="button" class="calc-key${OPS[key] ? ' op' : ''}${key === '=' ? ' eq' : ''}${key === 'C' ? ' clr' : ''}${key === '0' ? ' zero' : ''}" data-calc-key="${key}">${key}</button>`).join('')}</div>
      <div class="calc-actions"></div>
      <p class="calc-note muted"></p>
    </div>`;
  document.body.appendChild(box);
  box.addEventListener('click', (event) => {
    if (event.target === box || event.target.closest('[data-calc-close]')) { close(); return; }
    const key = event.target.closest('[data-calc-key]');
    if (key) { press(key.dataset.calcKey); return; }
    if (event.target.closest('[data-calc-use]')) { useResult(); return; }
    if (event.target.closest('[data-calc-copy]')) { copyResult(); }
  });
  document.addEventListener('keydown', (event) => {
    if (!box || box.hidden) return;
    const k = event.key;
    if (k === 'Escape') { close(); return; }
    if (/^[0-9]$/.test(k)) press(k);
    else if (k === '.' || k === ',') press('.');
    else if (k === '+') press('+');
    else if (k === '-') press('-');
    else if (k === '*' || k === 'x' || k === 'X') press('×');
    else if (k === '/') press('÷');
    else if (k === 'Backspace') press('⌫');
    else if (k === 'Delete') press('C');
    else if (k === 'Enter' || k === '=') {
      if (state.done && state.mode === 'use') useResult();
      else press('=');
    } else return;
    event.preventDefault();
  });
}

/**
 * Abre la calculadora.
 * mode 'use': botón "Usar resultado" que escribe en target (elemento o función).
 * mode 'copy': botón "Copiar resultado".
 */
export function openCalculator({ target = null, mode = 'use' } = {}) {
  if (!box) build();
  state = { expr: '', result: null, done: false, error: '', target, mode };
  const actions = box.querySelector('.calc-actions');
  actions.innerHTML = mode === 'use'
    ? '<button type="button" class="btn primary block" data-calc-use>Usar resultado</button>'
    : '<button type="button" class="btn primary block" data-calc-copy>Copiar resultado</button>';
  box.querySelector('.calc-note').textContent = mode === 'use' && target
    ? 'El resultado se pondrá en el campo de cantidad.'
    : '';
  box.hidden = false;
  paint();
}

/** Botón "Calculadora" para la barra superior. */
export function mountCalculatorButton(container, onClick) {
  if (!container || container.querySelector('[data-calc-open]')) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'calc-btn';
  button.setAttribute('data-calc-open', '');
  button.textContent = 'Calculadora';
  button.addEventListener('click', () => onClick());
  container.appendChild(button);
}

// Botón de la barra superior en ambas pantallas. En el participante, si hay un
// campo de cantidad visible, "Usar resultado" lo llena; si no, permite copiar.
function activeQuantityField() {
  const unk = document.getElementById('dlgUnknown');
  if (unk && !unk.hidden) return document.getElementById('unkQty');
  const cnt = document.getElementById('dlgCount');
  if (cnt && !cnt.hidden) return document.getElementById('cntQty');
  return null;
}

function openFromTopBar() {
  const isParticipant = Boolean(document.getElementById('cntQty'));
  if (!isParticipant) { openCalculator({ mode: 'copy' }); return; }
  const field = activeQuantityField();
  openCalculator(field ? { target: field, mode: 'use' } : { mode: 'copy' });
}

function mountTopButtons() {
  for (const slot of document.querySelectorAll('[data-calc-slot]')) mountCalculatorButton(slot, openFromTopBar);
}

if (typeof document !== 'undefined') document.addEventListener('click', (event) => {
  const mini = event.target.closest('[data-calc-for]');
  if (!mini) return;
  const field = document.getElementById(mini.dataset.calcFor);
  openCalculator({ target: field, mode: 'use' });
});

if (typeof document !== 'undefined') {
  new MutationObserver(mountTopButtons).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', mountTopButtons);
}
