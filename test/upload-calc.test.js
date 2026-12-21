import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { boot, cookieOf, jfetch } from './helpers.js';
import { parseCatalogBuffer, validateCatalog } from '../src/catalog-io.js';
import { evaluate } from '../public/js/calculator.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'test', 'fixtures', 'existencia_por_articulo.xlsx');

async function login(base) {
  const result = await jfetch(`${base}/api/admin/login`, { method: 'POST', body: { password: 'clave-prueba' } });
  assert.equal(result.res.status, 200);
  return cookieOf(result.res);
}

function upload(base, cookie, name, buffer) {
  const form = new FormData();
  form.append('file', new Blob([buffer]), name);
  return jfetch(`${base}/api/admin/catalogo`, { method: 'POST', cookie, form });
}

test('importa el Excel de Raúl: hoja Hoja1, título en fila 1, encabezados en fila 2', async () => {
  const parsed = await parseCatalogBuffer('existencia.xlsx', fs.readFileSync(fixture));
  validateCatalog(parsed);
  assert.equal(parsed.articles.length, 3149);
  assert.deepEqual(parsed.ignoredColumns, ['COSTO C/IMPUESTO', 'PRECIO C/IMPUESTO', 'COSTO TOTAL C/IMPUESTO']);
  const hoja = parsed.hojas[0];
  assert.equal(hoja.nombre, 'Hoja1');
  assert.equal(hoja.filaEncabezado, 2);
  assert.deepEqual(hoja.columnas, ['ARTICULO', 'DESCRIPCION', 'LINEA', 'COSTO C/IMPUESTO', 'PRECIO C/IMPUESTO', 'EXISTENCIA', 'COSTO TOTAL C/IMPUESTO']);
  assert.deepEqual(hoja.detectadas, { codigo: 'ARTICULO', descripcion: 'DESCRIPCION', linea: 'LINEA', existencia: 'EXISTENCIA' });
  const first = parsed.articles[0];
  assert.equal(first.code, '0001');
  assert.equal(first.description, 'ARTICULO PRUEBA ABC');
  const huevo = parsed.articles.find((a) => a.code === 'ABA267');
  assert.ok(Math.abs(huevo.systemQty) < 1e-30, 'ruido de punto flotante se lee tal cual y se guarda como 0');
  assert.equal(JSON.stringify(parsed.articles).toLowerCase().includes('costo'), false);
});

test('subida por la API: éxito con detalle, errores claros y base anterior intacta', async () => {
  const ctx = await boot();
  try {
    const cookie = await login(ctx.base);
    const before = await jfetch(`${ctx.base}/api/admin/catalogo`, { cookie });
    assert.equal(before.data.articulos, 4);
    assert.equal(before.data.equivalencias, 1);

    const ok = await upload(ctx.base, cookie, 'Existencia por articulo.xlsx', fs.readFileSync(fixture));
    assert.equal(ok.res.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.ok, true);
    assert.equal(ok.data.archivo, 'Existencia por articulo.xlsx');
    assert.equal(ok.data.antes, 4);
    assert.equal(ok.data.articulos, 3149);
    // El archivo no trae cajas: se intenta conservar las presentaciones anteriores,
    // pero solo de artículos que siguen en el catálogo nuevo (7501 no viene en este archivo).
    assert.equal(ok.data.equivalencias, 0);
    assert.equal(ok.data.hojas[0].nombre, 'Hoja1');
    assert.equal(ok.data.columnasIgnoradas.length, 3);
    assert.ok(ok.data.actualizado);

    // Participantes no reciben costos.
    const health = await jfetch(`${ctx.base}/api/health`);
    assert.equal(health.data.articulos, 3149);

    // Error: columnas equivocadas.
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Hoja1');
    ws.addRow(['FOO', 'BAR']);
    ws.addRow(['1', '2']);
    const bad = await upload(ctx.base, cookie, 'malo.xlsx', Buffer.from(await wb.xlsx.writeBuffer()));
    assert.equal(bad.res.status, 400);
    assert.match(bad.data.error, /No encontré las columnas/);
    assert.match(bad.data.error, /Columnas encontradas: FOO, BAR/);
    assert.match(bad.data.error, /intacta/);

    // Error: formato .xls
    const xls = await upload(ctx.base, cookie, 'viejo.xls', Buffer.from('cualquier cosa'));
    assert.equal(xls.res.status, 400);
    assert.match(xls.data.error, /\.xls/);

    // Error: archivo dañado con extensión xlsx
    const broken = await upload(ctx.base, cookie, 'roto.xlsx', Buffer.from('no es excel'));
    assert.equal(broken.res.status, 400);
    assert.match(broken.data.error, /no es un Excel/);

    // Error: demasiado grande (más de 15 MB)
    const big = await upload(ctx.base, cookie, 'grande.xlsx', Buffer.alloc(16 * 1024 * 1024, 1));
    assert.equal(big.res.status, 413);
    assert.match(big.data.error, /15 MB/);

    // Sin sesión
    const noAuth = await upload(ctx.base, '', 'x.xlsx', fs.readFileSync(fixture));
    assert.equal(noAuth.res.status, 401);

    const after = await jfetch(`${ctx.base}/api/admin/catalogo`, { cookie });
    assert.equal(after.data.articulos, 3149, 'los errores no cambian la base');

    const bundled = await jfetch(`${ctx.base}/api/admin/catalogo/incluido`, { method: 'POST', cookie, body: {} });
    assert.equal(bundled.res.status, 200);
    assert.equal(bundled.data.antes, 3149);
    assert.equal(bundled.data.archivo, 'Catálogo incluido en la app');
  } finally {
    await ctx.stop();
  }
});

test('calculadora: operaciones, precedencia y errores', () => {
  assert.equal(evaluate('12×4+6'), 54);
  assert.equal(evaluate('2+3×4'), 14);
  assert.equal(evaluate('10÷4'), 2.5);
  assert.equal(evaluate('1.5×2'), 3);
  assert.throws(() => evaluate('5÷0'), /cero/);
});

test('interfaz: calculadora, alertas de subida y service worker v7', async () => {
  const ctx = await boot();
  try {
    for (const asset of ['/js/calculator.js']) {
      const res = await fetch(`${ctx.base}${asset}`);
      assert.equal(res.status, 200);
    }
    const calc = await (await fetch(`${ctx.base}/js/calculator.js`)).text();
    assert.match(calc, /Usar resultado/);
    assert.match(calc, /Copiar resultado/);
    const part = await (await fetch(`${ctx.base}/participante.html`)).text();
    assert.match(part, /data-calc-slot/);
    assert.equal((part.match(/data-calc-for=/g) || []).length, 3);
    assert.match(part, /\/js\/calculator\.js/);
    const adminHtml = await (await fetch(`${ctx.base}/`)).text();
    assert.match(adminHtml, /\/js\/calculator\.js/);
    const admin = await (await fetch(`${ctx.base}/admin.js`)).text();
    assert.match(admin, /data-calc-slot/);
    assert.match(admin, /Base de datos cargada correctamente/);
    assert.match(admin, /Error al subir la base de datos/);
    assert.match(admin, /Subiendo y procesando base de datos…/);
    const sw = await (await fetch(`${ctx.base}/sw.js`)).text();
    assert.match(sw, /supermass-inv-v7/);
    assert.match(sw, /\/js\/calculator\.js/);
  } finally {
    await ctx.stop();
  }
});
