import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { boot, cookieOf, jfetch } from './helpers.js';
import { createMemoryStorage, createOfflineQueue } from '../public/js/offline-queue.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

async function login(base) {
  const result = await jfetch(`${base}/api/admin/login`, { method: 'POST', body: { password: 'clave-prueba' } });
  assert.equal(result.res.status, 200);
  return cookieOf(result.res);
}

test('dos participantes, cola sin señal, consolidado y Excel', async () => {
  const ctx = await boot();
  try {
    const health = await jfetch(`${ctx.base}/api/health`);
    assert.equal(health.data.ok, true);
    assert.equal(health.data.db, 'sqlite');
    assert.equal(health.data.articulos, 4);

    const bad = await jfetch(`${ctx.base}/api/admin/login`, { method: 'POST', body: { password: 'incorrecta' } });
    assert.equal(bad.res.status, 401);

    const logo = await fetch(`${ctx.base}/brand/logo-supermass.png`);
    const massito = await fetch(`${ctx.base}/brand/massito.png`);
    assert.equal(logo.status, 200);
    assert.equal(massito.status, 200);
    const home = await fetch(`${ctx.base}/`);
    const html = await home.text();
    assert.match(html, /Inventario Super Mass/);
    const css = await (await fetch(`${ctx.base}/styles.css`)).text();
    assert.match(css, /Montserrat/);
    assert.match(css, /#D0181C/);

    const cookie = await login(ctx.base);
    const created = await jfetch(`${ctx.base}/api/admin/sesiones`, {
      method: 'POST', cookie, body: { name: 'Conteo de diciembre', date: '2026-12-10' },
    });
    assert.equal(created.res.status, 201);
    const sessionId = created.data.id;

    const ana = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/participantes`, {
      method: 'POST', cookie, body: { name: 'Ana', zones: 'Pasillo 1, Pasillo 2' },
    });
    const luis = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/participantes`, {
      method: 'POST', cookie, body: { zones: 'Bodega' },
    });
    assert.equal(ana.res.status, 201);
    assert.match(ana.data.joinUrl, /\/p\/[A-Za-z0-9_-]{20,}/);
    assert.match(ana.data.qrDataUrl, /^data:image\/png/);
    const anaToken = ana.data.joinUrl.split('/p/')[1];
    const luisToken = luis.data.joinUrl.split('/p/')[1];

    const anaJoin = await jfetch(`${ctx.base}/api/p/${anaToken}/entrar`, { method: 'POST', body: { name: 'Ana' } });
    const luisJoin = await jfetch(`${ctx.base}/api/p/${luisToken}/entrar`, { method: 'POST', body: { name: 'Luis' } });
    assert.equal(anaJoin.res.status, 200);
    assert.equal(luisJoin.data.participant.name, 'Luis');
    assert.equal(anaJoin.data.participant.zones.length, 2);

    const catalog = await jfetch(`${ctx.base}/api/p/${anaToken}/catalogo`);
    assert.equal(catalog.data.articulos.length, 4);
    const jugo = catalog.data.articulos.find((article) => article.code === '041789');
    assert.equal(jugo.systemQty, undefined);
    assert.equal(JSON.stringify(jugo).includes('987654'), false);
    const arroz = catalog.data.articulos.find((article) => article.code === '7501');
    assert.equal(arroz.equivalences[0].qty, 12);

    const anaQueue = createOfflineQueue(createMemoryStorage(), 'ana');
    await anaQueue.enqueue({
      clientId: 'ana-linea-1', articleCode: '7501', description: 'ARROZ 1KG', zone: 'Pasillo 1',
      qty: 10, inputMode: 'piezas', capturedAt: '2026-12-10T15:00:00.000Z',
    });
    await anaQueue.enqueue({
      clientId: 'ana-linea-2', articleCode: '7501', description: 'ARROZ 1KG', zone: 'Pasillo 1',
      qty: 2, inputMode: 'piezas', capturedAt: '2026-12-10T15:01:00.000Z',
    });
    assert.equal((await anaQueue.pending()).length, 2);

    const anaSync = await jfetch(`${ctx.base}/api/p/${anaToken}/sync`, {
      method: 'POST', body: { lines: await anaQueue.pending() },
    });
    assert.equal(anaSync.res.status, 200);
    assert.deepEqual(anaSync.data.accepted.sort(), ['ana-linea-1', 'ana-linea-2']);
    await anaQueue.markSynced(anaSync.data.accepted);
    assert.equal((await anaQueue.pending()).length, 0);

    const luisSync = await jfetch(`${ctx.base}/api/p/${luisToken}/sync`, {
      method: 'POST',
      body: {
        lines: [
          { clientId: 'luis-linea-1', articleCode: '7501', zone: 'pasillo 1', qty: 4, inputMode: 'piezas' },
          {
            clientId: 'luis-linea-2', articleCode: '17501', zone: 'Pasillo 2', inputMode: 'cajas',
            qtyBoxes: 2, piecesPerBox: 12,
          },
        ],
      },
    });
    assert.equal(luisSync.res.status, 200, JSON.stringify(luisSync.data));
    assert.deepEqual(luisSync.data.rejected, []);

    const replay = await jfetch(`${ctx.base}/api/p/${anaToken}/sync`, {
      method: 'POST',
      body: { lines: [{ clientId: 'ana-linea-1', articleCode: '7501', zone: 'Pasillo 1', qty: 99, inputMode: 'piezas' }] },
    });
    assert.equal(replay.data.accepted.length, 1);

    const mid = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/consolidado`, { cookie });
    const arrozMid = mid.data.rows.find((row) => row.code === '7501');
    assert.equal(arrozMid.qty, 40);
    assert.equal(arrozMid.difference, -60);
    assert.equal(arrozMid.conflict, true);
    const clashes = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/repetidos`, { cookie });
    assert.equal(clashes.data.repetidos.length, 1);
    assert.equal(clashes.data.repetidos[0].participants.length, 2);

    const leading = await jfetch(`${ctx.base}/api/p/${anaToken}/sync`, {
      method: 'POST',
      body: { lines: [{ clientId: 'ana-jugo', articleCode: '41789', zone: 'Pasillo 1', qty: 1, inputMode: 'piezas' }] },
    });
    assert.equal(leading.data.rejected.length, 0);

    const captures = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/capturas`, { cookie });
    const byClient = Object.fromEntries(captures.data.capturas.map((line) => [line.clientId, line]));
    assert.equal(byClient['ana-jugo'].articleCode, '041789');
    assert.equal(byClient['luis-linea-2'].qty, 24);
    assert.equal(byClient['luis-linea-2'].qtyBoxes, 2);

    await jfetch(`${ctx.base}/api/admin/capturas/${byClient['ana-jugo'].id}/anular`, {
      method: 'POST', cookie, body: { reason: 'Prueba de código con ceros' },
    });
    await jfetch(`${ctx.base}/api/admin/capturas/${byClient['luis-linea-1'].id}/anular`, {
      method: 'POST', cookie, body: { reason: 'Luis repitió el pasillo de Ana' },
    });

    const afterVoid = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/consolidado`, { cookie });
    assert.equal(afterVoid.data.rows.find((row) => row.code === '7501').qty, 36);
    assert.equal(afterVoid.data.conflicts, 0);

    const edited = await jfetch(`${ctx.base}/api/admin/capturas/${byClient['ana-linea-1'].id}`, {
      method: 'PATCH', cookie, body: { qty: 7, zone: 'Pasillo 1', reason: 'Ana corrigió una caja abierta' },
    });
    assert.equal(edited.res.status, 200);
    const finalRows = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/consolidado`, { cookie });
    const arrozFinal = finalRows.data.rows.find((row) => row.code === '7501');
    assert.equal(arrozFinal.qty, 33);
    assert.equal(arrozFinal.difference, -67);

    const missing = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/sin-contar`, { cookie, });
    assert.equal(missing.data.total, 3);
    assert.ok(missing.data.rows.some((row) => row.code === '7502'));

    const history = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/historial`, { cookie });
    assert.ok(history.data.historial.some((event) => event.action === 'captura.editar'));
    assert.ok(history.data.historial.some((event) => event.action === 'captura.anular'));

    const file = await fetch(`${ctx.base}/api/admin/sesiones/${sessionId}/export.xlsx`, { headers: { Cookie: cookie } });
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-type'), /spreadsheet/);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await file.arrayBuffer()));
    const consolidated = workbook.getWorksheet('Consolidado');
    const header = consolidated.getRow(1).values.slice(1);
    assert.equal(header[0], 'ARTICULO');
    assert.equal(header[5], 'CONTEO');
    const dataRow = [];
    consolidated.eachRow((row, number) => {
      if (number > 1 && row.getCell(1).value === '7501') dataRow.push(row);
    });
    assert.equal(dataRow.length, 1);
    assert.equal(Number(dataRow[0].getCell(6).value), 33);
    assert.equal(Number(dataRow[0].getCell(7).value), -67);
    assert.equal(dataRow[0].getCell(10).value || '', '');
    const detail = workbook.getWorksheet('Detalle');
    let boxes = null;
    detail.eachRow((row, number) => {
      if (number > 1 && row.getCell(14).value === byClient['luis-linea-2'].id) boxes = row;
    });
    assert.equal(Number(boxes.getCell(7).value), 24);
    assert.equal(Number(boxes.getCell(8).value), 2);
    assert.equal(Number(boxes.getCell(9).value), 12);
    assert.ok(workbook.getWorksheet('Sin contar').rowCount >= 4);

    const resumen = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/resumen`, { cookie });
    assert.equal(resumen.data.participants.find((person) => person.name === 'Ana').activeLines, 2);
    assert.equal(resumen.data.participants.find((person) => person.name === 'Luis').qty, 24);

    const closed = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/cerrar`, { method: 'POST', cookie, body: {} });
    assert.equal(closed.data.status, 'closed');
    const blocked = await jfetch(`${ctx.base}/api/p/${anaToken}/sync`, {
      method: 'POST',
      body: { lines: [{ clientId: 'ana-tarde', articleCode: '7502', zone: 'Pasillo 1', qty: 1, inputMode: 'piezas' }] },
    });
    assert.equal(blocked.res.status, 403);
    assert.equal(blocked.data.code, 'closed');

    const extra = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/participantes`, {
      method: 'POST', cookie, body: { name: 'Rosa', zones: 'Rack C' },
    });
    const rosaToken = extra.data.joinUrl.split('/p/')[1];
    await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/reabrir`, { method: 'POST', cookie, body: {} });
    await jfetch(`${ctx.base}/api/p/${rosaToken}/entrar`, { method: 'POST', body: { name: 'Rosa' } });
    await jfetch(`${ctx.base}/api/admin/participantes/${extra.data.id}/anular`, { method: 'POST', cookie, body: {} });
    const revoked = await jfetch(`${ctx.base}/api/p/${rosaToken}/sync`, {
      method: 'POST',
      body: { lines: [{ clientId: 'rosa-1', articleCode: '7502', zone: 'Rack C', qty: 1, inputMode: 'piezas' }] },
    });
    assert.equal(revoked.res.status, 403);
    assert.equal(revoked.data.code, 'revoked');

    const csv = 'codigo,descripcion,linea,unidad,existencia,precio\n999,LECHE 1L,LACTEOS,PZ,4,424242.42\n';
    const form = new FormData();
    form.append('file', new Blob([csv], { type: 'text/csv' }), 'catalogo.csv');
    const uploaded = await jfetch(`${ctx.base}/api/admin/catalogo`, { method: 'POST', cookie, form });
    assert.equal(uploaded.res.status, 200, JSON.stringify(uploaded.data));
    assert.equal(uploaded.data.articulos, 1);
    assert.ok(uploaded.data.columnasIgnoradas.some((name) => name.toLowerCase() === 'precio'));
    const after = await jfetch(`${ctx.base}/api/p/${anaToken}/catalogo`);
    assert.equal(after.data.articulos.length, 1);
    assert.equal(after.data.articulos[0].code, '999');
    assert.equal(JSON.stringify(after.data).includes('424242'), false);
    assert.equal(JSON.stringify(after.data).includes('987654'), false);
  } finally {
    await ctx.stop();
  }
});

test('carga el catálogo real del CEDIS', async () => {
  const ctx = await boot(null, { catalogPath: path.join(root, 'seed', 'articulos.json') });
  try {
    const health = await jfetch(`${ctx.base}/api/health`);
    assert.equal(health.data.articulos, 3084);
    const cookie = await login(ctx.base);
    const session = await jfetch(`${ctx.base}/api/admin/sesiones`, {
      method: 'POST', cookie, body: { name: 'Base real', date: '2026-12-10' },
    });
    const person = await jfetch(`${ctx.base}/api/admin/sesiones/${session.data.id}/participantes`, {
      method: 'POST', cookie, body: { name: 'Bodega' },
    });
    const token = person.data.joinUrl.split('/p/')[1];
    await jfetch(`${ctx.base}/api/p/${token}/entrar`, { method: 'POST', body: { name: 'Bodega' } });
    const catalog = await jfetch(`${ctx.base}/api/p/${token}/catalogo`);
    assert.equal(catalog.data.articulos.length, 3084);
    const item = catalog.data.articulos.find((article) => article.code === '7501728028114');
    assert.equal(item.description, 'DURAZNOS EN MITADES DON AGUSTIN 480 GR');
    assert.equal(item.systemQty, undefined);
    assert.equal(JSON.stringify(item).includes('systemQty'), false);
    const box = catalog.data.articulos.find((article) => article.code === '75002343');
    assert.ok(box.equivalences.some((eq) => eq.qty === 12));
  } finally {
    await ctx.stop();
  }
});
