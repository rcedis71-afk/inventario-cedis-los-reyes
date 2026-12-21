import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseCatalogBuffer } from './catalog-io.js';
import { writeCatalog } from './catalog-store.js';

const SEED_HASH_KEY = 'seed_hash';
const SEED_VERSION_KEY = 'seed_version';
const SOURCE_KEY = 'catalog_source'; // 'seed' (viene del archivo) o 'manual' (lo subió el administrador)

async function getMeta(db, key) {
  const row = await db.get('SELECT meta_value FROM app_meta WHERE key = ?', [key]);
  return row?.meta_value ?? null;
}

async function setMeta(db, key, value) {
  await db.run(
    `INSERT INTO app_meta (key, meta_value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET meta_value = excluded.meta_value`,
    [key, String(value)],
  );
}

export async function markCatalogManual(db) {
  await setMeta(db, SOURCE_KEY, 'manual');
}

function seedInfo(buffer) {
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  let label = '';
  try {
    const head = JSON.parse(buffer.toString('utf8'));
    label = typeof head?.version === 'string' ? head.version : '';
  } catch { /* la versión es solo una etiqueta para el log */ }
  return { hash, label };
}

/**
 * Carga o actualiza el catálogo desde el archivo semilla al arrancar.
 * - Base sin artículos: carga la semilla.
 * - Semilla distinta de la ya cargada: la reemplaza SOLO si nadie ha contado nada
 *   (no hay capturas) y el administrador no subió un catálogo propio. Si no, conserva el actual y lo registra.
 * Devuelve { action, ... } para el log y las pruebas.
 */
export async function syncSeedCatalog(db, catalogPath, log = console) {
  if (!fs.existsSync(catalogPath)) {
    throw new Error(`No encontré el catálogo inicial en ${catalogPath}`);
  }
  const buffer = fs.readFileSync(catalogPath);
  const { hash, label } = seedInfo(buffer);
  const name = path.basename(catalogPath);
  const tag = label ? `${label} (${hash.slice(0, 12)})` : hash.slice(0, 12);

  const existing = await db.get('SELECT COUNT(*) AS n FROM articles');
  const empty = Number(existing?.n || 0) === 0;

  async function load(action) {
    const parsed = await parseCatalogBuffer(name, buffer);
    await writeCatalog(db, parsed);
    await setMeta(db, SEED_HASH_KEY, hash);
    await setMeta(db, SEED_VERSION_KEY, label);
    await setMeta(db, SOURCE_KEY, 'seed');
    log.log?.(`[catálogo] ${action}: ${parsed.articles.length} artículos, ${parsed.equivalences.length} equivalencias (semilla ${tag}).`);
    return { action, articulos: parsed.articles.length, equivalencias: parsed.equivalences.length };
  }

  if (empty) return load('cargado');

  const storedHash = await getMeta(db, SEED_HASH_KEY);
  if (storedHash === hash) return { action: 'igual' };

  const source = await getMeta(db, SOURCE_KEY);
  if (source === 'manual') {
    log.log?.(`[catálogo] Semilla nueva ${tag} NO aplicada: el administrador subió su propio catálogo. Se conserva el actual.`);
    return { action: 'conservado', reason: 'manual' };
  }
  const lines = await db.get('SELECT COUNT(*) AS n FROM count_lines');
  const sessions = await db.get('SELECT COUNT(*) AS n FROM inventory_sessions');
  if (Number(lines?.n || 0) > 0) {
    log.log?.(`[catálogo] Semilla nueva ${tag} NO aplicada: ya hay ${lines.n} capturas de conteo (${sessions?.n || 0} inventarios). Se conserva el catálogo actual.`);
    return { action: 'conservado', reason: 'capturas' };
  }
  return load('reemplazado');
}

/**
 * Aplica el catálogo incluido (seed/articulos.json) cuando el administrador lo pide.
 * Solo reemplaza artículos y equivalencias; las capturas de conteo no se tocan.
 */
export async function applyBundledSeed(db, catalogPath) {
  if (!fs.existsSync(catalogPath)) {
    throw new Error(`No encontré el catálogo incluido en ${catalogPath}`);
  }
  const buffer = fs.readFileSync(catalogPath);
  const { hash, label } = seedInfo(buffer);
  const parsed = await parseCatalogBuffer(path.basename(catalogPath), buffer);
  if (!parsed.articles.length) {
    const error = new Error('El catálogo incluido no tiene artículos.');
    error.status = 400;
    throw error;
  }
  const before = await db.get('SELECT COUNT(*) AS n FROM articles');
  const beforeEq = await db.get('SELECT COUNT(*) AS n FROM equivalences');
  await writeCatalog(db, parsed);
  await setMeta(db, SEED_HASH_KEY, hash);
  await setMeta(db, SEED_VERSION_KEY, label);
  await setMeta(db, SOURCE_KEY, 'seed');
  return {
    antes: Number(before?.n || 0),
    equivalenciasAntes: Number(beforeEq?.n || 0),
    archivo: 'Catálogo incluido en la app',
    hojas: (parsed.hojas || []).map((hoja) => ({ nombre: hoja.nombre, filaEncabezado: hoja.filaEncabezado, columnas: hoja.columnas, detectadas: hoja.detectadas })),
    articulos: parsed.articles.length,
    equivalencias: parsed.equivalences.length,
    seedVersion: label,
  };
}

export async function bundledSeedInfo(catalogPath) {
  if (!fs.existsSync(catalogPath)) return null;
  const buffer = fs.readFileSync(catalogPath);
  const { label } = seedInfo(buffer);
  try {
    const payload = JSON.parse(buffer.toString('utf8'));
    const n = Array.isArray(payload?.articulos) ? payload.articulos.length : Number(payload?.total || 0);
    return { version: label, articulos: n };
  } catch {
    return { version: label, articulos: 0 };
  }
}
