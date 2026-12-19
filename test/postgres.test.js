import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { cookieOf, jfetch } from './helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = process.env.TEST_DATABASE_URL;

test('Postgres: arranca con la semilla real, migra y guarda artículos para dar de alta', { skip: !url }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-pg-'));
  const { app, close, db } = await createApp({
    adminPassword: 'clave-prueba',
    sessionSecret: 'secreto-de-prueba',
    sqlitePath: path.join(dir, 'unused.sqlite'),
    catalogPath: path.join(root, 'seed', 'articulos.json'),
    databaseUrl: url,
    nodeEnv: 'test',
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal(db.driver, 'postgres');
    const health = await jfetch(`${base}/api/health`);
    assert.equal(health.data.articulos, 3084);
    const cols = await db.all(`SELECT column_name FROM information_schema.columns WHERE table_name = 'count_lines'`);
    for (const c of ['note', 'department', 'unit_cost']) assert.ok(cols.some((col) => col.column_name === c), c);

    const login = await jfetch(`${base}/api/admin/login`, { method: 'POST', body: { password: 'clave-prueba' } });
    const cookie = cookieOf(login.res);
    const session = await jfetch(`${base}/api/admin/sesiones`, { method: 'POST', cookie, body: { name: 'PG', date: '2026-12-18' } });
    const sid = session.data.id;
    const p = await jfetch(`${base}/api/admin/sesiones/${sid}/participantes`, { method: 'POST', cookie, body: { name: 'Ana', zones: 'Pasillo 1' } });
    const token = p.data.joinUrl.split('/p/')[1];
    await jfetch(`${base}/api/p/${token}/entrar`, { method: 'POST', body: { name: 'Ana' } });
    const sync = await jfetch(`${base}/api/p/${token}/sync`, {
      method: 'POST',
      body: { lines: [{ clientId: 'pg-alta-00001', articleCode: '', description: 'Cajeta de prueba', zone: 'Pasillo 1', qty: 4, manual: true, unitCost: 12.34, note: 'pg' }] },
    });
    assert.deepEqual(sync.data.accepted, ['pg-alta-00001'], JSON.stringify(sync.data));
    const altas = await jfetch(`${base}/api/admin/sesiones/${sid}/no-sistema`, { cookie });
    assert.equal(altas.data.total, 1);
    assert.deepEqual(altas.data.resumen[0].departments, ['UNTABLES']);
    assert.deepEqual(altas.data.resumen[0].costs, [12.34]);
    const cons = await jfetch(`${base}/api/admin/sesiones/${sid}/consolidado`, { cookie });
    assert.equal(cons.data.rows.length, 0);
    const file = await fetch(`${base}/api/admin/sesiones/${sid}/altas.xlsx`, { headers: { Cookie: cookie } });
    assert.equal(file.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
