import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { cookieOf, jfetch } from './helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pgUrl = process.env.TEST_DATABASE_URL;
const CODE = '010900199056'; // PAPEL ALUMINIO REYNOLDS
const BOX_CODE = '041594206232';
const BOX_BARCODE = '00041594200094';

async function start(databaseUrl = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-prev-'));
  const made = await createApp({
    adminPassword: 'clave-prueba',
    sessionSecret: 'secreto-de-prueba',
    sqlitePath: path.join(dir, 'prev.sqlite'),
    catalogPath: path.join(root, 'seed', 'articulos.json'),
    databaseUrl,
    nodeEnv: 'test',
  });
  const server = made.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    db: made.db,
    async stop() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await made.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function scenario(ctx) {
  const login = await jfetch(`${ctx.base}/api/admin/login`, { method: 'POST', body: { password: 'clave-prueba' } });
  const cookie = cookieOf(login.res);
  const created = await jfetch(`${ctx.base}/api/admin/sesiones`, { method: 'POST', cookie, body: { name: 'Conteo previo', date: '2026-12-22' } });
  const sessionId = created.data.id;
  const tokens = {};
  const ids = {};
  for (const name of ['Ana', 'Beto']) {
    const p = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/participantes`, { method: 'POST', cookie, body: { name, zones: 'Pasillo 1' } });
    tokens[name] = p.data.joinUrl.split('/p/')[1];
    ids[name] = p.data.id;
    await jfetch(`${ctx.base}/api/p/${tokens[name]}/entrar`, { method: 'POST', body: { name } });
  }
  const sync = (who, lines) => jfetch(`${ctx.base}/api/p/${tokens[who]}/sync`, { method: 'POST', body: { lines } });
  const counts = (who, code = '') => jfetch(`${ctx.base}/api/p/${tokens[who]}/conteos${code ? `?codigo=${encodeURIComponent(code)}` : ''}`);
  const now = () => new Date().toISOString();

  // Sin conteos: 0.
  let r = await counts('Ana', CODE);
  assert.equal(r.res.status, 200);
  assert.equal(r.data.total_contado, 0);
  assert.equal(r.data.mi_conteo, 0);
  assert.equal(r.res.headers.get('cache-control'), 'no-store');

  assert.equal((await jfetch(`${ctx.base}/api/p/token-invalido-xxxxxxxx/conteos`)).res.status, 404);

  await sync('Ana', [{ clientId: 'ana-prev-0001', articleCode: CODE, zone: 'Pasillo 1', qty: 4, capturedAt: now() }]);
  await sync('Beto', [
    { clientId: 'beto-prev-0001', articleCode: CODE, zone: 'Pasillo 2', qty: 6, capturedAt: now() },
    { clientId: 'beto-prev-0002', articleCode: BOX_CODE, zone: 'Pasillo 2', qty: 80, qtyBoxes: 2, piecesPerBox: 40, inputMode: 'cajas', capturedAt: now() },
  ]);

  r = await counts('Ana', CODE);
  assert.equal(r.data.codigo, CODE);
  assert.equal(r.data.total_contado, 10);
  assert.equal(r.data.mi_conteo, 4);
  assert.deepEqual(r.data.conteos[CODE], { total: 10, mio: 4 });
  assert.doesNotMatch(r.text, /cost|precio|unit_cost/i, 'no expone costos');

  r = await counts('Beto', CODE);
  assert.equal(r.data.total_contado, 10);
  assert.equal(r.data.mi_conteo, 6);

  // Código de caja: se resuelve al artículo.
  r = await counts('Ana', BOX_BARCODE);
  assert.equal(r.data.codigo, BOX_CODE);
  assert.equal(r.data.total_contado, 80);
  assert.equal(r.data.mi_conteo, 0);

  // Sumar acumula.
  await sync('Ana', [{ clientId: 'ana-prev-0002', articleCode: CODE, zone: 'Pasillo 1', qty: 3, capturedAt: now() }]);
  r = await counts('Ana', CODE);
  assert.equal(r.data.total_contado, 13);
  assert.equal(r.data.mi_conteo, 7);

  // Captura anulada no cuenta.
  await jfetch(`${ctx.base}/api/p/${tokens.Ana}/capturas/ana-prev-0002/anular`, { method: 'POST', body: {} });
  r = await counts('Ana', CODE);
  assert.equal(r.data.total_contado, 10);
  assert.equal(r.data.mi_conteo, 4);

  // Eliminar el conteo de Beto: baja el total.
  const del = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/participantes/${ids.Beto}/eliminar-conteo`, { method: 'POST', cookie, body: {} });
  assert.equal(del.res.status, 200);
  r = await counts('Ana', CODE);
  assert.equal(r.data.total_contado, 4);
  r = await counts('Ana', BOX_CODE);
  assert.equal(r.data.total_contado, 0);

  // Reiniciar inventario: todo en 0.
  await sync('Beto', [{ clientId: 'beto-prev-0003', articleCode: CODE, zone: 'Pasillo 2', qty: 2, capturedAt: now() }]);
  const reset = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/reiniciar`, { method: 'POST', cookie, body: { confirmacion: 'REINICIAR' } });
  assert.equal(reset.res.status, 200);
  r = await counts('Ana', CODE);
  assert.equal(r.data.total_contado, 0);
  assert.deepEqual(r.data.conteos, {});
}

test('conteo previo por producto para participantes (SQLite)', async () => {
  const ctx = await start('');
  try { await scenario(ctx); } finally { await ctx.stop(); }
});

test('conteo previo por producto para participantes (Postgres)', { skip: !pgUrl }, async () => {
  const ctx = await start(pgUrl);
  try {
    // No se borran tablas: otros archivos de prueba usan la misma base de Postgres al mismo tiempo.
    await scenario(ctx);
  } finally { await ctx.stop(); }
});

test('interfaz: aviso "Ya se contó" y pregunta "¿Deseas sumar al conteo?", service worker v9', async () => {
  const ctx = await start('');
  try {
    const html = await (await fetch(`${ctx.base}/participante.html`)).text();
    assert.match(html, /id="cntPrevio"/);
    assert.match(html, /id="dlgSumar"/);
    assert.match(html, /Sí, sumar/);
    const js = await (await fetch(`${ctx.base}/participante.js`)).text();
    assert.ok(js.includes('Ya se contó:'));
    assert.ok(js.includes('¿Deseas sumar al conteo?'));
    assert.ok(js.includes('¿Deseas sumar'));
    assert.ok(js.includes('Quedaría en'));
    assert.match(js, /\/conteos/);
    assert.match(js, /total_contado|conteos/);
    const sw = await (await fetch(`${ctx.base}/sw.js`)).text();
    assert.match(sw, /supermass-inv-v9/);
    assert.match(sw, /\/participante\.js/);
  } finally { await ctx.stop(); }
});
