import ExcelJS from 'exceljs';
import { norm } from '../public/js/text.js';

const COST_HEADER = /^(costo|costos|precio|precios|price|cost|importe|valor|costo unitario|precio venta|precio compra|precio de venta|precio de compra)$/;

export function normHeader(value) {
  return norm(asText(value)).replace(/[^a-z0-9]+/g, ' ').trim();
}

export function asText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text || '').join('').trim();
    if (value.text) return asText(value.text);
    if (value.result != null) return asText(value.result);
  }
  return String(value).trim();
}

export function asCode(value) {
  const text = asText(value);
  if (!text) return '';
  if (/^\d+\.0+$/.test(text)) return text.replace(/\.0+$/, '');
  return text;
}

export function parseNumber(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  let text = asText(value).replace(/\s/g, '');
  if (!text) return null;
  if (text.includes(',') && text.includes('.')) {
    if (text.lastIndexOf(',') > text.lastIndexOf('.')) text = text.replace(/\./g, '').replace(',', '.');
    else text = text.replace(/,/g, '');
  } else if (text.includes(',')) {
    text = text.replace(',', '.');
  }
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function findColumn(headers, aliases) {
  return headers.findIndex((header) => aliases.includes(header));
}

function classify(headerCells) {
  const headers = headerCells.map((cell) => normHeader(cell));
  const ignored = headerCells
    .filter((cell) => COST_HEADER.test(normHeader(cell)))
    .map((cell) => asText(cell));
  const description = findColumn(headers, ['descripcion', 'descrip', 'nombre', 'producto']);
  const articulo = findColumn(headers, ['articulo', 'clave', 'sku']);
  const codigo = findColumn(headers, ['codigo', 'codigo de barras', 'barcode', 'cod', 'codigo barras']);
  const piezas = findColumn(headers, ['piezas por caja', 'piezas caja', 'factor', 'piezas', 'cantidad', 'pzas caja', 'cantidad empaque']);
  const empaque = findColumn(headers, ['empaque', 'presentacion']);
  const unidadEmpaque = findColumn(headers, ['unidad empaque']);
  const line = findColumn(headers, ['linea', 'departamento', 'depto']);
  const unit = findColumn(headers, ['unidad', 'um']);
  const system = findColumn(headers, ['existencia', 'existencia sistema', 'stock', 'existencias']);
  const location = findColumn(headers, ['ubicacion', 'localizacion']);
  const brand = findColumn(headers, ['marca']);
  const box = findColumn(headers, ['codigo caja', 'barras caja', 'equivalencia', 'codigo empaque', 'barcode caja']);

  if (description >= 0 && (articulo >= 0 || codigo >= 0)) {
    return {
      kind: 'articles',
      description,
      code: articulo >= 0 ? articulo : codigo,
      line,
      unit,
      system,
      location,
      brand,
      box,
      piezas,
      empaque,
      unidadEmpaque,
      ignored,
    };
  }
  if ((articulo >= 0 || codigo >= 0) && piezas >= 0 && description < 0 && (box >= 0 || (articulo >= 0 && codigo >= 0))) {
    return {
      kind: 'equivalences',
      article: articulo >= 0 ? articulo : codigo,
      barcode: box >= 0 ? box : codigo,
      piezas,
      empaque,
      unidadEmpaque,
      ignored,
    };
  }
  return { kind: 'unknown', ignored };
}

function cell(row, index) {
  if (index < 0) return '';
  return row[index];
}

export function tablesFromMatrix(matrix) {
  const articles = new Map();
  const equivalences = new Map();
  const ignored = [];
  if (!matrix?.length) return { articles, equivalences, ignored };

  let layout = null;
  let headerAt = -1;
  for (let i = 0; i < Math.min(matrix.length, 8); i += 1) {
    const found = classify(matrix[i] || []);
    if (found.kind !== 'unknown') {
      layout = found;
      headerAt = i;
      break;
    }
  }
  if (!layout) return { articles, equivalences, ignored };
  ignored.push(...layout.ignored);

  for (const row of matrix.slice(headerAt + 1)) {
    if (layout.kind === 'articles') {
      const code = asCode(cell(row, layout.code));
      const description = asText(cell(row, layout.description)).slice(0, 180);
      if (!code || !description) continue;
      articles.set(code, {
        code,
        description,
        line: asText(cell(row, layout.line)).slice(0, 80),
        unit: asText(cell(row, layout.unit)).slice(0, 20),
        systemQty: parseNumber(cell(row, layout.system)),
        location: asText(cell(row, layout.location)).slice(0, 80),
        brand: asText(cell(row, layout.brand)).slice(0, 40),
        family: '',
        subfamily: '',
      });
      const box = asCode(cell(row, layout.box));
      const pieces = parseNumber(cell(row, layout.piezas));
      if (box && pieces > 0) {
        equivalences.set(`${code} ${box}`, {
          articleCode: code,
          barcode: box,
          qty: pieces,
          packageName: asText(cell(row, layout.empaque)).slice(0, 40),
          packageUnit: asText(cell(row, layout.unidadEmpaque)).slice(0, 20),
        });
      }
    } else {
      const articleCode = asCode(cell(row, layout.article));
      const barcode = asCode(cell(row, layout.barcode));
      const qty = parseNumber(cell(row, layout.piezas));
      if (!articleCode || !barcode || !(qty > 0)) continue;
      equivalences.set(`${articleCode} ${barcode}`, {
        articleCode,
        barcode,
        qty,
        packageName: asText(cell(row, layout.empaque)).slice(0, 40),
        packageUnit: asText(cell(row, layout.unidadEmpaque)).slice(0, 20),
      });
    }
  }
  return { articles, equivalences, ignored };
}

function finish(parts) {
  const articles = new Map();
  const equivalences = new Map();
  const ignored = [];
  for (const part of parts) {
    for (const [key, value] of part.articles) articles.set(key, value);
    for (const [key, value] of part.equivalences) equivalences.set(key, value);
    ignored.push(...part.ignored);
  }
  return {
    articles: [...articles.values()],
    equivalences: [...equivalences.values()],
    ignoredColumns: [...new Set(ignored.map((name) => name.trim()).filter(Boolean))],
  };
}

export function parseCsvCatalog(text) {
  const source = String(text || '').replace(/^\uFEFF/, '');
  const firstLine = source.split(/\r?\n/, 1)[0] || '';
  const delimiter = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [];
  let current = '';
  let quoted = false;
  const normalized = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (let i = 0; i < normalized.length; i += 1) {
    const char = normalized[i];
    if (quoted) {
      if (char === '"') {
        if (normalized[i + 1] === '"') {
          current += '"';
          i += 1;
        } else quoted = false;
      } else current += char;
    } else if (char === '"') quoted = true;
    else if (char === delimiter) {
      row.push(current);
      current = '';
    } else if (char === '\n') {
      row.push(current);
      rows.push(row);
      row = [];
      current = '';
    } else current += char;
  }
  if (current.length || row.length) {
    row.push(current);
    rows.push(row);
  }
  const matrix = rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ''));
  return finish([tablesFromMatrix(matrix)]);
}

function jsonArticles(payload) {
  const articles = new Map();
  const equivalences = new Map();
  const list = payload.articulos || payload.articles || [];
  for (const item of list) {
    const code = asCode(item.a ?? item.code ?? item.articulo ?? item.codigo);
    const description = asText(item.d ?? item.description ?? item.descripcion).slice(0, 180);
    if (!code || !description) continue;
    articles.set(code, {
      code,
      description,
      line: asText(item.l ?? item.line ?? item.linea).slice(0, 80),
      unit: asText(item.u ?? item.unit ?? item.unidad).slice(0, 20),
      systemQty: parseNumber(item.e ?? item.systemQty ?? item.existencia),
      location: asText(item.ub ?? item.location ?? item.ubicacion).slice(0, 80),
      brand: asText(item.m ?? item.brand ?? item.marca).slice(0, 40),
      family: asText(item.f ?? item.family ?? item.familia).slice(0, 40),
      subfamily: asText(item.sf ?? item.subfamily ?? item.subfamilia).slice(0, 40),
    });
  }
  for (const item of payload.equivalencias || payload.equivalences || []) {
    const articleCode = asCode(item.a ?? item.articleCode ?? item.articulo);
    const barcode = asCode(item.k ?? item.barcode ?? item.codigo);
    const qty = parseNumber(item.q ?? item.qty ?? item.piezas);
    if (!articleCode || !barcode || !(qty > 0)) continue;
    equivalences.set(`${articleCode} ${barcode}`, {
      articleCode,
      barcode,
      qty,
      packageName: asText(item.emp ?? item.packageName ?? item.empaque).slice(0, 40),
      packageUnit: asText(item.packageUnit ?? item.u ?? '').slice(0, 20),
    });
  }
  return finish([{ articles, equivalences, ignored: [] }]);
}

export async function parseXlsxCatalog(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const parts = [];
  for (const sheet of workbook.worksheets) {
    const matrix = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values = [];
      row.eachCell({ includeEmpty: true }, (cell, column) => {
        values[column - 1] = cell.value;
      });
      matrix.push(values);
    });
    parts.push(tablesFromMatrix(matrix));
  }
  return finish(parts);
}

function looksLikeJson(buffer) {
  const start = buffer.toString('utf8', 0, Math.min(buffer.length, 80)).trim();
  return start.startsWith('{') || start.startsWith('[');
}

export async function parseCatalogBuffer(filename, buffer) {
  const name = (filename || '').toLowerCase();
  if (name.endsWith('.json') || looksLikeJson(buffer)) {
    let payload;
    try {
      payload = JSON.parse(buffer.toString('utf8'));
    } catch {
      const error = new Error('El JSON no se pudo leer.');
      error.status = 400;
      throw error;
    }
    if (!payload || typeof payload !== 'object') {
      const error = new Error('El JSON no tiene artículos.');
      error.status = 400;
      throw error;
    }
    return jsonArticles(payload);
  }
  if (name.endsWith('.csv') || name.endsWith('.txt')) return parseCsvCatalog(buffer.toString('utf8'));
  return parseXlsxCatalog(buffer);
}
