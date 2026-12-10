import { norm, stripZeros } from './text.js';

function remember(map, code, value, overwrite) {
  const c = (code ?? '').toString().trim();
  if (!c) return;
  const keys = [c];
  const stripped = stripZeros(c);
  if (stripped && stripped !== c) keys.push(stripped);
  for (const key of keys) {
    if (overwrite || !map.has(key)) map.set(key, value);
  }
}

export function articleHay(article) {
  const packs = (article.equivalences || [])
    .map((e) => `${e.barcode || ''} ${e.packageName || e.package_name || ''}`)
    .join(' ');
  return norm(`${article.code} ${article.description} ${article.line || ''} ${article.unit || ''} ${packs}`);
}

export function indexCatalog(catalog) {
  const articles = catalog.articles || [];
  for (const article of articles) article._hay = articleHay(article);
  const byCode = new Map();
  const byBarcode = new Map();
  for (const article of articles) {
    byCode.set(article.code, article);
    remember(byBarcode, article.code, { article, factor: 1, equivalence: null }, true);
  }
  for (const article of articles) {
    for (const equivalence of article.equivalences || []) {
      remember(
        byBarcode,
        equivalence.barcode,
        { article, factor: Number(equivalence.qty) || 1, equivalence },
        false,
      );
    }
  }
  const lines = [...new Set(articles.map((a) => a.line).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'es'));
  return { articles, byCode, byBarcode, lines };
}

export function resolveCode(index, raw) {
  const code = (raw ?? '').toString().trim();
  if (!code) return null;
  return index.byBarcode.get(code) || index.byBarcode.get(stripZeros(code)) || null;
}

export function searchLocal(index, query, { line = '', limit = 40 } = {}) {
  const words = norm(query).split(' ').filter(Boolean);
  const lineN = norm(line);
  const out = [];
  const seen = new Set();
  const push = (article) => {
    if (!article || seen.has(article.code)) return;
    seen.add(article.code);
    out.push(article);
  };
  if (words.length) {
    const hit = resolveCode(index, query.trim());
    if (hit) push(hit.article);
  }
  for (const article of index.articles) {
    if (out.length >= limit) break;
    if (!words.length && !lineN) break;
    if (lineN && norm(article.line) !== lineN) continue;
    if (words.length && !words.every((word) => article._hay.includes(word))) continue;
    push(article);
  }
  return out;
}
