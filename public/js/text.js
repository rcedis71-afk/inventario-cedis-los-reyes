/** Texto compartido entre el servidor y la PWA. */

export function norm(s) {
  return (s ?? '')
    .toString()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function normZone(s) {
  return norm(s).replace(/[^a-z0-9]+/g, ' ').trim();
}

export function stripZeros(code) {
  return (code ?? '').toString().trim().replace(/^0+/, '');
}

export function round3(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  return Math.round((x + Number.EPSILON) * 1000) / 1000;
}

export function esc(s) {
  return (s ?? '').toString().replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export function parseZones(input) {
  const list = Array.isArray(input) ? input : String(input ?? '').split(/[\n,;]+/);
  const out = [];
  for (const raw of list) {
    const z = String(raw).trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!z) continue;
    if (!out.some((x) => normZone(x) === normZone(z))) out.push(z);
    if (out.length >= 30) break;
  }
  return out;
}

export function asNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
