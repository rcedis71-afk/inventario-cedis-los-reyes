import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { cookieOf, jfetch } from './helpers.js';

const quiet = { log() {} };

async function open(dir, { token = '', adminPassword = '' } = {}) {
  const logs = [];
  const made = await createApp({
    adminPassword,
    sessionSecret: 'secreto-de-prueba',
    sqlitePath: path.join(dir, 'reset.sqlite'),
    catalogPath: path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'seed', 'articulos.json'),
    databaseUrl: '',
    resetAdminPasswordToken: token,
    logger: { log: (line) => logs.push(String(line)) },
  });
  const server = made.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    db: made.db,
    logs,
    estado: async () => (await jfetch(`${base}/api/admin/estado`)).data,
    async stop() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await made.close();
    },
  };
}

async function setPassword(base, password) {
  return jfetch(`${base}/api/admin/configurar`, { method: 'POST', body: { password, confirm: password, pregunta: '¿En qué ciudad naciste?', respuesta: 'Morelia' } });
}

test('restablecer contraseña: una vez por token; la nueva se conserva; otro token restablece otra vez', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-'));
  let app;
  try {
    app = await open(dir);
    assert.equal((await app.estado()).needsSetup, true);
    const created = await setPassword(app.base, 'clave-olvidada');
    assert.equal(created.res.status, 200);
    const cookie = cookieOf(created.res);
    const session = await jfetch(`${app.base}/api/admin/sesiones`, { method: 'POST', cookie, body: { name: 'Conteo real', date: '2026-12-18' } });
    assert.equal(session.res.status, 201);
    const before = {
      sesiones: (await app.db.get('SELECT COUNT(*) AS n FROM inventory_sessions')).n,
      capturas: (await app.db.get('SELECT COUNT(*) AS n FROM count_lines')).n,
      articulos: (await app.db.get('SELECT COUNT(*) AS n FROM articles')).n,
    };
    assert.equal((await jfetch(`${app.base}/api/admin/yo`, { cookie })).res.status, 200);
    await app.stop();

    // Token nuevo: restablece una vez.
    app = await open(dir, { token: ' 2026-12-18-1 ' });
    let st = await app.estado();
    assert.equal(st.needsSetup, true);
    assert.equal(st.passwordSource, 'ninguna');
    assert.ok(app.logs.some((line) => /restablecida \(token 2026-12-18-1\)/.test(line)));
    assert.equal((await jfetch(`${app.base}/api/admin/yo`, { cookie })).res.status, 401, 'sesión anterior cerrada');
    const old = await jfetch(`${app.base}/api/admin/login`, { method: 'POST', body: { password: 'clave-olvidada' } });
    assert.equal(old.res.status, 409);
    const again = await setPassword(app.base, 'clave-nueva-1');
    assert.equal(again.res.status, 200);
    await app.stop();

    // Mismo token: no borra la contraseña nueva.
    app = await open(dir, { token: '2026-12-18-1' });
    st = await app.estado();
    assert.equal(st.needsSetup, false);
    assert.equal(st.passwordSource, 'base');
    const login = await jfetch(`${app.base}/api/admin/login`, { method: 'POST', body: { password: 'clave-nueva-1' } });
    assert.equal(login.res.status, 200);
    const cookie2 = cookieOf(login.res);
    await app.stop();

    // Token distinto: restablece otra vez.
    app = await open(dir, { token: '2026-12-18-2' });
    st = await app.estado();
    assert.equal(st.needsSetup, true);
    assert.equal((await jfetch(`${app.base}/api/admin/yo`, { cookie: cookie2 })).res.status, 401);
    const after = {
      sesiones: (await app.db.get('SELECT COUNT(*) AS n FROM inventory_sessions')).n,
      capturas: (await app.db.get('SELECT COUNT(*) AS n FROM count_lines')).n,
      articulos: (await app.db.get('SELECT COUNT(*) AS n FROM articles')).n,
    };
    assert.deepEqual(after, before);
    assert.equal(Number(after.sesiones), 1);
    await app.stop();

    // Sin token: no cambia nada.
    app = await open(dir);
    assert.equal((await app.estado()).needsSetup, true);
    await app.stop();
  } finally {
    try { await app?.stop(); } catch { /* ya cerrado */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('con ADMIN_PASSWORD definida, el token de restablecer no hace nada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-'));
  try {
    const app = await open(dir, { token: 'x-1', adminPassword: 'clave-del-servidor' });
    const st = await app.estado();
    assert.equal(st.passwordSource, 'servidor');
    assert.ok(app.logs.some((line) => /ignorado/.test(line)));
    const row = await app.db.get("SELECT meta_value FROM app_meta WHERE key = 'last_password_reset_token'");
    assert.equal(row, null);
    await app.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
