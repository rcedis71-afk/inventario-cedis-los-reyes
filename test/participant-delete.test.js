import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { cookieOf, jfetch } from './helpers.js';
import { createOfflineQueue, createMemoryStorage } from '../public/js/offline-queue.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pgUrl = process.env.TEST_DATABASE_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function start(databaseUrl = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-pdel-'));
  const made = await createApp({
    adminPassword: 'clave-prueba',
    sessionSecret: 'secreto-de-prueba',
    sqlitePath: path.join(dir, 'pdel.sqlite'),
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
  const created = await jfetch(`${ctx.base}/api/admin/sesiones`, { method: 'POST', cookie, body: { name: 'Borrar por persona', date: '2026-12-21' } });
  const sessionId = created.data.id;
  const tokens = {};
  const ids = {};
  for (const [name, zones] of [['Ana', 'Pasillo 1'], ['Beto', 'Pasillo 2']]) {
    const p = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/participantes`, { method: 'POST', cookie, body: { name, zones } });
    tokens[name] = p.data.joinUrl.split('/p/')[1];
    ids[name] = p.data.id;
    await jfetch(`${ctx.base}/api/p/${tokens[name]}/entrar`, { method: 'POST', body: { name } });
  }
  const now = () => new Date().toISOString();
  const sync = (token, lines) => jfetch(`${ctx.base}/api/p/${token}/sync`, { method: 'POST', body: { lines } });

  const anaLines = [
    { clientId: 'ana-cat-0001', articleCode: '75', zone: 'Pasillo 1', qty: 2, inputMode: 'piezas', capturedAt: now(), epoch: 0 },
    { clientId: 'ana-cat-0002', articleCode: '75', zone: 'Pasillo 1', qty: 3, inputMode: 'piezas', capturedAt: now(), epoch: 0 },
    { clientId: 'ana-alta-0001', articleCode: '', description: 'Producto raro de Ana', zone: 'Pasillo 1', qty: 1, inputMode: 'piezas', manual: true, capturedAt: now(), epoch: 0 },
  ];
  // Captura de Ana guardada en el teléfono sin señal (todavía no subida).
  const anaOffline = { clientId: 'ana-offline-01', articleCode: '75', zone: 'Pasillo 1', qty: 4, inputMode: 'piezas', capturedAt: now(), epoch: 0 };
  const betoLines = [
    { clientId: 'beto-cat-0001', articleCode: '75', zone: 'Pasillo 2', qty: 5, inputMode: 'piezas', capturedAt: now(), epoch: 0 },
    { clientId: 'beto-alta-0001', articleCode: '', description: 'Producto raro de Beto', zone: 'Pasillo 2', qty: 2, inputMode: 'piezas', manual: true, capturedAt: now(), epoch: 0 },
  ];
  let r = await sync(tokens.Ana, anaLines);
  assert.equal(r.data.accepted.length, 3, JSON.stringify(r.data));
  r = await sync(tokens.Beto, betoLines);
  assert.equal(r.data.accepted.length, 2, JSON.stringify(r.data));

  const url = `${ctx.base}/api/admin/sesiones/${sessionId}/participantes/${ids.Ana}/eliminar-conteo`;
  const noAuth = await jfetch(url, { method: 'POST', body: {} });
  assert.equal(noAuth.res.status, 401);

  let people = (await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/participantes`, { cookie })).data.participantes;
  const anaBefore = people.find((p) => p.id === ids.Ana);
  assert.equal(anaBefore.activeLines, 3);
  assert.equal(anaBefore.totalLines, 3);

  await sleep(20);
  const del = await jfetch(url, { method: 'POST', cookie, body: {} });
  assert.equal(del.res.status, 200, JSON.stringify(del.data));
  assert.equal(del.data.ok, true);
  assert.equal(del.data.eliminadas, 3);
  assert.equal(del.data.participante.name, 'Ana');
  assert.equal(del.data.participante.activeLines, 0);

  const capturas = (await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/capturas`, { cookie })).data.capturas;
  assert.equal(capturas.length, 2);
  assert.ok(capturas.every((c) => c.participantName === 'Beto'), 'solo quedan las capturas de Beto');
  const altas = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/no-sistema`, { cookie });
  assert.doesNotMatch(JSON.stringify(altas.data), /Producto raro de Ana/);
  assert.match(JSON.stringify(altas.data), /Producto raro de Beto/);

  people = (await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/participantes`, { cookie })).data.participantes;
  const ana = people.find((p) => p.id === ids.Ana);
  assert.equal(ana.status, 'active');
  assert.deepEqual(ana.zones, ['Pasillo 1']);
  assert.equal(ana.activeLines, 0);
  assert.equal(people.find((p) => p.id === ids.Beto).activeLines, 2);

  const bootAna = await jfetch(`${ctx.base}/api/p/${tokens.Ana}`);
  assert.equal(bootAna.res.status, 200, 'el enlace de Ana sigue funcionando');
  assert.equal(bootAna.data.lines.length, 0);
  assert.ok(bootAna.data.participantClearedAt);

  const history = (await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/historial`, { cookie })).data.historial;
  const entry = history.find((e) => e.action === 'participante.conteo_eliminar');
  assert.ok(entry, 'historial registra la eliminación');
  assert.equal(entry.detail.mensaje, 'Conteo de participante eliminado');
  assert.equal(entry.detail.participante, 'Ana');
  assert.equal(entry.detail.capturasEliminadas, 3);

  // Reenvío de capturas ya sincronizadas y de una pendiente sin señal: se descartan.
  const replay = await sync(tokens.Ana, [...anaLines, anaOffline]);
  assert.equal(replay.res.status, 200);
  assert.deepEqual(replay.data.accepted, []);
  assert.deepEqual(replay.data.discarded.sort(), ['ana-alta-0001', 'ana-cat-0001', 'ana-cat-0002', 'ana-offline-01']);
  assert.equal(replay.data.lines.length, 0);

  // Beto no se ve afectado aunque reenvíe.
  const betoAgain = await sync(tokens.Beto, betoLines);
  assert.equal(betoAgain.data.accepted.length, 2);
  assert.deepEqual(betoAgain.data.discarded, []);

  // Capturas nuevas de Ana después de eliminar: se aceptan.
  await sleep(20);
  const fresh = await sync(tokens.Ana, [{ clientId: 'ana-nueva-0001', articleCode: '75', zone: 'Pasillo 1', qty: 7, inputMode: 'piezas', capturedAt: now(), epoch: 0 }]);
  assert.deepEqual(fresh.data.accepted, ['ana-nueva-0001']);
  assert.equal(fresh.data.lines.length, 1);

  // Teléfono: la cola local quita lo anterior y conserva lo nuevo.
  const queue = createOfflineQueue(createMemoryStorage(), 'q');
  for (const item of anaLines) await queue.enqueue({ ...item });
  await queue.markSynced(anaLines.map((l) => l.clientId));
  await queue.enqueue({ ...anaOffline });
  await sleep(5);
  const newer = { clientId: 'ana-nueva-0002', articleCode: '75', zone: 'Pasillo 1', qty: 1, capturedAt: new Date(Date.now() + 1000).toISOString() };
  await queue.enqueue(newer);
  const removed = await queue.applyParticipantClear(bootAna.data.participantClearedAt, bootAna.data.participantClearedCapture);
  assert.equal(removed, 4);
  assert.deepEqual((await queue.list()).map((i) => i.clientId), ['ana-nueva-0002']);

  // Participante de otro inventario o inexistente.
  const missing = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/participantes/no-existe/eliminar-conteo`, { method: 'POST', cookie, body: {} });
  assert.equal(missing.res.status, 404);
}

test('eliminar conteo de un participante (SQLite)', async () => {
  const ctx = await start('');
  try { await scenario(ctx); } finally { await ctx.stop(); }
});

test('eliminar conteo de un participante (Postgres)', { skip: !pgUrl }, async () => {
  const ctx = await start(pgUrl);
  try {
    // Base de pruebas limpia para este escenario.
    for (const table of ['count_lines', 'participants', 'inventory_sessions', 'audit_log', 'reset_discards', 'participant_clears']) {
      await ctx.db.run(`DELETE FROM ${table}`);
    }
    await scenario(ctx);
  } finally { await ctx.stop(); }
});

test('interfaz: botón Eliminar conteo y confirmación, service worker v9', async () => {
  const ctx = await start('');
  try {
    const js = await (await fetch(`${ctx.base}/admin.js`)).text();
    assert.match(js, /Eliminar conteo/);
    assert.ok(js.includes('¿Estás seguro de que deseas eliminar la partida?'));
    assert.ok(js.includes('Sí, eliminar'));
    assert.ok(js.includes('>Cancelar<'));
    assert.match(js, /eliminar-conteo/);
    assert.match(js, /data-action="ask-delete-count"/);
    const sw = await (await fetch(`${ctx.base}/sw.js`)).text();
    assert.match(sw, /supermass-inv-v9/);
  } finally { await ctx.stop(); }
});
