// Sugiere el departamento (línea) de un artículo que no está en el sistema,
// comparando su descripción con los artículos del catálogo. Funciona en el
// teléfono (sin señal, con el catálogo descargado) y en el servidor.

import { norm } from './text.js';

export const SIN_CLASIFICAR = 'SIN CLASIFICAR';

// Reglas del CEDIS indicadas por el administrador.
const RULES = [
  { words: ['SUERO', 'SUEROS'], line: 'FARMACIA' },
  { words: ['CAJETA', 'CAJETAS'], line: 'UNTABLES' },
  { words: ['WINDEX'], line: 'LIMP MULTIUSOS' },
];

const STOP = new Set([
  'DE', 'DEL', 'LA', 'EL', 'LOS', 'LAS', 'CON', 'SIN', 'PARA', 'Y', 'EN', 'POR', 'AL', 'SABOR', 'SAB',
  'ORIGINAL', 'CLASICO', 'CLASICA', 'NUEVO', 'NUEVA', 'GRANDE', 'CHICO', 'CHICA', 'MEDIANO', 'FAMILIAR',
  'ML', 'LT', 'LTS', 'L', 'G', 'GR', 'GRS', 'KG', 'KGS', 'PZA', 'PZAS', 'PZ', 'PZS', 'C', 'U',
]);

export function tokens(text) {
  return norm(text)
    .toUpperCase()
    .replace(/[^A-Z0-9Ñ]+/g, ' ')
    .split(' ')
    .filter((word) => word && !STOP.has(word) && !/^\d+([A-Z]*)$/.test(word) && word.length > 1);
}

function resolveLine(lines, wanted) {
  const target = norm(wanted).toUpperCase();
  return (lines || []).find((line) => norm(line).toUpperCase() === target) || wanted;
}

/** Prepara el índice descripción -> línea. articles: [{ description, line }] */
export function buildDepartmentIndex(articles) {
  const byToken = new Map();
  const lines = new Set();
  const list = [];
  for (const article of articles || []) {
    const line = String(article.line || '').trim();
    if (!line || line === 'SYS') continue;
    lines.add(line);
    const words = tokens(article.description);
    if (!words.length) continue;
    list.push({ words, line });
    words.forEach((word, position) => {
      const entry = byToken.get(word) || [];
      entry.push({ index: list.length - 1, position });
      byToken.set(word, entry);
    });
  }
  return { byToken, list, lines: [...lines].sort((a, b) => a.localeCompare(b, 'es')), size: list.length };
}

/** Devuelve { line, source: 'regla' | 'catalogo' | '' } */
export function suggestDepartment(description, index) {
  const words = tokens(description);
  if (!words.length) return { line: '', source: '' };
  for (const rule of RULES) {
    if (words.some((word) => rule.words.includes(word))) {
      return { line: resolveLine(index?.lines, rule.line), source: 'regla' };
    }
  }
  if (!index?.byToken) return { line: '', source: '' };
  const scores = new Map();
  const df = [];
  words.forEach((word, position) => {
    const hits = index.byToken.get(word) || [];
    df.push(hits.length);
    const weight = 1 / Math.sqrt(Math.max(1, hits.length));
    for (const hit of hits) {
      // La primera palabra de la descripción suele ser el tipo de producto.
      const line = index.list[hit.index].line;
      const lead = (position === 0 ? 1.6 : 1) * (hit.position === 0 ? 1.5 : 1);
      scores.set(line, (scores.get(line) || 0) + weight * lead);
    }
  });
  let best = '';
  let bestScore = 0;
  for (const [line, score] of scores) {
    if (score > bestScore) { best = line; bestScore = score; }
  }
  return best ? { line: best, source: 'catalogo' } : { line: '', source: '' };
}
