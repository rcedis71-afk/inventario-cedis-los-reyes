import crypto from 'node:crypto';
import { indexCatalog } from '../public/js/catalog-search.js';

function mapArticle(row) {
  return {
    code: row.code,
    description: row.description,
    line: row.line || '',
    unit: row.unit || '',
    systemQty: row.system_qty == null ? null : Number(row.system_qty),
    location: row.location || '',
    brand: row.brand || '',
    family: row.family || '',
    subfamily: row.subfamily || '',
    equivalences: [],
  };
}

export function toPublicArticle(article) {
  return {
    code: article.code,
    description: article.description,
    line: article.line || '',
    unit: article.unit || '',
    location: article.location || '',
    equivalences: (article.equivalences || []).map((item) => ({
      barcode: item.barcode,
      qty: item.qty,
      packageName: item.packageName || '',
      packageUnit: item.packageUnit || '',
    })),
  };
}

export async function readCatalog(db) {
  const rows = await db.all(
    'SELECT code, description, line, unit, system_qty, location, brand, family, subfamily FROM articles ORDER BY description',
  );
  const articles = rows.map(mapArticle);
  const byCode = new Map(articles.map((article) => [article.code, article]));
  const equivalences = await db.all(
    'SELECT article_code, barcode, qty, package_name, package_unit FROM equivalences',
  );
  for (const row of equivalences) {
    const article = byCode.get(row.article_code);
    if (!article) continue;
    article.equivalences.push({
      barcode: row.barcode,
      qty: Number(row.qty),
      packageName: row.package_name || '',
      packageUnit: row.package_unit || '',
    });
  }
  const versionRow = await db.get('SELECT meta_value FROM app_meta WHERE key = ?', ['catalog_version']);
  const index = indexCatalog({ articles });
  return {
    articles,
    index,
    version: versionRow?.meta_value || '',
    equivalences: equivalences.length,
  };
}

// Postgres guarda system_qty como REAL (4 bytes): valores diminutos (p. ej. -3e-93,
// ruido de punto flotante que equivale a 0) provocan "out of range". Se guardan como 0.
export function pgReal(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.abs(n) < 1e-37 ? 0 : n;
}

export async function writeCatalog(db, parsed) {
  const version = new Date().toISOString();
  await db.transaction(async (tx) => {
    if (parsed.articles.length) {
      await tx.run('DELETE FROM equivalences');
      await tx.run('DELETE FROM articles');
      for (const article of parsed.articles) {
        await tx.run(
          `INSERT INTO articles (code, description, line, unit, system_qty, location, brand, family, subfamily)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            article.code,
            article.description,
            article.line || '',
            article.unit || '',
            pgReal(article.systemQty),
            article.location || '',
            article.brand || '',
            article.family || '',
            article.subfamily || '',
          ],
        );
      }
      const known = new Set(parsed.articles.map((article) => article.code));
      for (const item of parsed.equivalences) {
        if (!known.has(item.articleCode)) continue;
        await tx.run(
          `INSERT INTO equivalences (id, article_code, barcode, qty, package_name, package_unit)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [crypto.randomUUID(), item.articleCode, item.barcode, pgReal(item.qty) ?? 0, item.packageName || '', item.packageUnit || ''],
        );
      }
    } else if (parsed.equivalences.length) {
      await tx.run('DELETE FROM equivalences');
      const knownRows = await tx.all('SELECT code FROM articles');
      const known = new Set(knownRows.map((row) => row.code));
      for (const item of parsed.equivalences) {
        if (!known.has(item.articleCode)) continue;
        await tx.run(
          `INSERT INTO equivalences (id, article_code, barcode, qty, package_name, package_unit)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [crypto.randomUUID(), item.articleCode, item.barcode, item.qty, item.packageName || '', item.packageUnit || ''],
        );
      }
    }
    await tx.run(
      `INSERT INTO app_meta (key, meta_value) VALUES ('catalog_version', ?)
       ON CONFLICT(key) DO UPDATE SET meta_value = excluded.meta_value`,
      [version],
    );
  });
  return version;
}
