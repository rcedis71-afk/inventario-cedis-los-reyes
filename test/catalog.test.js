import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { indexCatalog, resolveCode, searchLocal } from '../public/js/catalog-search.js';
import { consolidate } from '../src/consolidate.js';
import { parseCsvCatalog, parseXlsxCatalog } from '../src/catalog-io.js';

test('busca por descripción y por código con ceros a la izquierda', () => {
  const index = indexCatalog({
    articles: [
      {
        code: '041789',
        description: 'JUGO LATA',
        line: 'JUGOS',
        unit: 'PZ',
        equivalences: [],
      },
      {
        code: '7501',
        description: 'ARROZ 1KG',
        line: 'ABARROTES',
        unit: 'PZ',
        equivalences: [{ barcode: '17501', qty: 12, packageName: 'CAJA CON 12' }],
      },
    ],
  });
  assert.equal(resolveCode(index, '41789').article.code, '041789');
  assert.equal(resolveCode(index, '17501').factor, 12);
  assert.equal(searchLocal(index, 'arroz 1kg')[0].code, '7501');
  assert.equal(searchLocal(index, '', { line: 'JUGOS' })[0].code, '041789');
});

test('dos personas en la misma zona son un repetido; otra zona no', () => {
  const lines = [
    { id: '1', status: 'active', articleCode: '7501', description: 'ARROZ', participantId: 'a', participantName: 'Ana', zone: 'Pasillo 1', qty: 10, unknown: false },
    { id: '2', status: 'active', articleCode: '7501', description: 'ARROZ', participantId: 'a', participantName: 'Ana', zone: 'pasillo  1', qty: 2, unknown: false },
    { id: '3', status: 'active', articleCode: '7501', description: 'ARROZ', participantId: 'b', participantName: 'Luis', zone: 'PASILLO 1', qty: 4, unknown: false },
    { id: '4', status: 'active', articleCode: '7501', description: 'ARROZ', participantId: 'b', participantName: 'Luis', zone: 'Pasillo 2', qty: 24, unknown: false },
  ];
  const articles = [{ code: '7501', description: 'ARROZ', line: 'ABARROTES', unit: 'PZ', systemQty: 100 }];
  const { rows, conflicts } = consolidate(lines, articles);
  assert.equal(rows[0].qty, 40);
  assert.equal(rows[0].difference, -60);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].zone, 'Pasillo 1');
  assert.equal(conflicts[0].participants.length, 2);
});

test('el CSV y el Excel ignoran costos', async () => {
  const csv = parseCsvCatalog('codigo,descripcion,linea,unidad,existencia,costo\n999,LECHE 1L,LACTEOS,PZ,4,424242.42\n');
  assert.equal(csv.articles.length, 1);
  assert.equal(csv.articles[0].systemQty, 4);
  assert.ok(csv.ignoredColumns.some((name) => name.toLowerCase() === 'costo'));
  assert.equal(JSON.stringify(csv).includes('424242'), false);

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Articulos');
  sheet.addRow(['Articulo', 'Descripcion', 'Linea', 'Unidad', 'Existencia', 'Precio', 'Codigo caja', 'Piezas por caja', 'Empaque']);
  sheet.addRow(['7501', 'ARROZ 1KG', 'ABARROTES', 'PZ', 100, 424242.42, '17501', 12, 'CAJA CON 12']);
  const eqs = workbook.addWorksheet('Equivalencias');
  eqs.addRow(['Articulo', 'Codigo', 'Piezas', 'Empaque']);
  eqs.addRow(['7501', '17501999', 24, 'CAJA CON 24']);
  const parsed = await parseXlsxCatalog(Buffer.from(await workbook.xlsx.writeBuffer()));
  assert.equal(parsed.articles[0].code, '7501');
  assert.equal(parsed.equivalences.length, 2);
  assert.equal(JSON.stringify(parsed).includes('424242'), false);
});
