import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { createApp } from '../src/app.js';
import { cookieOf, jfetch } from './helpers.js';

const quiet = { log() {} };

function seedFile(dir, name, version, items) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify({
    version,
    articulos: items.map(([a, d, e]) => ({ a, d, l: 'X', u: 'PZ', e })),
    equivalencias: [],
  }));
  return file;
}

const opened = new Set();

test.afterEach(async () => {
  for (const app of [...opened]) await app.stop();
});

async function open(dir, catalogPath, logger = quiet) {
  const made = await createApp({
    adminPassword: 'clave-prueba',
    sessionSecret: 'secreto-de-prueba',
    sqlitePath: path.join(dir, 'seed.sqlite'),
    catalogPath,
    databaseUrl: '',
    logger,
  });
  const server = made.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const handle = {
    base,
    async count() {
      return (await jfetch(`${base}/api/health`)).data.articulos;
    },
    async stop() {
      if (!opened.has(handle)) return;
      opened.delete(handle);
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await made.close();
    },
  };
  opened.add(handle);
  return handle;
}

async function countSomething(base) {
  const login = await jfetch(`${base}/api/admin/login`, { method: 'POST', body: { password: 'clave-prueba' } });
  const cookie = cookieOf(login.res);
  const session = await jfetch(`${base}/api/admin/sesiones`, { method: 'POST', cookie, body: { name: 'Conteo', date: '2026-12-10' } });
  const person = await jfetch(`${base}/api/admin/sesiones/${session.data.id}/participantes`, { method: 'POST', cookie, body: { zones: 'A' } });
  const token = person.data.joinUrl.split('/p/')[1];
  await jfetch(`${base}/api/p/${token}/entrar`, { method: 'POST', body: { name: 'Ana' } });
  const sync = await jfetch(`${base}/api/p/${token}/sync`, {
    method: 'POST',
    body: { lines: [{ clientId: 'ana-linea-0001', articleCode: '1', description: 'UNO', zone: 'A', qty: 3, inputMode: 'piezas', capturedAt: '2026-12-10T15:00:00.000Z' }] },
  });
  assert.equal(sync.res.status, 200);
  assert.deepEqual(sync.data.accepted, ['ana-linea-0001'], JSON.stringify(sync.data));
  return cookie;
}

test('semilla nueva sin capturas reemplaza el catálogo; igual no lo toca', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  try {
    const v1 = seedFile(dir, 'a.json', 'v1', [['1', 'UNO', 1], ['2', 'DOS', 2]]);
    let app = await open(dir, v1);
    assert.equal(await app.count(), 2);
    await app.stop();

    app = await open(dir, v1);
    assert.equal(await app.count(), 2);
    await app.stop();

    const v2 = seedFile(dir, 'a.json', 'v2', [['1', 'UNO', 1], ['2', 'DOS', 2], ['3', 'TRES', 3]]);
    const logs = [];
    app = await open(dir, v2, { log: (line) => logs.push(line) });
    assert.equal(await app.count(), 3);
    assert.ok(logs.some((line) => /reemplazado: 3 art/.test(line)));
    await app.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('con capturas de conteo se conserva el catálogo y se registra', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  try {
    const v1 = seedFile(dir, 'a.json', 'v1', [['1', 'UNO', 1], ['2', 'DOS', 2]]);
    let app = await open(dir, v1);
    await countSomething(app.base);
    await app.stop();

    const v2 = seedFile(dir, 'a.json', 'v2', [['1', 'UNO', 1], ['3', 'TRES', 3], ['4', 'CUATRO', 4]]);
    const logs = [];
    app = await open(dir, v2, { log: (line) => logs.push(line) });
    assert.equal(await app.count(), 2);
    assert.ok(logs.some((line) => /NO aplicada.*capturas/.test(line)));
    await app.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('un inventario creado pero sin capturas no bloquea la actualización', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  try {
    const v1 = seedFile(dir, 'a.json', 'v1', [['1', 'UNO', 1]]);
    let app = await open(dir, v1);
    const login = await jfetch(`${app.base}/api/admin/login`, { method: 'POST', body: { password: 'clave-prueba' } });
    await jfetch(`${app.base}/api/admin/sesiones`, { method: 'POST', cookie: cookieOf(login.res), body: { name: 'Vacío', date: '2026-12-10' } });
    await app.stop();
    const v2 = seedFile(dir, 'a.json', 'v2', [['1', 'UNO', 1], ['2', 'DOS', 2]]);
    app = await open(dir, v2);
    assert.equal(await app.count(), 2);
    await app.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('un catálogo subido por el administrador no se pisa con la semilla', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  try {
    const v1 = seedFile(dir, 'a.json', 'v1', [['1', 'UNO', 1]]);
    let app = await open(dir, v1);
    const login = await jfetch(`${app.base}/api/admin/login`, { method: 'POST', body: { password: 'clave-prueba' } });
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Hoja1');
    sheet.addRow(['codigo', 'descripcion', 'linea', 'unidad', 'existencia']);
    sheet.addRow(['9', 'NUEVO MANUAL', 'M', 'PZ', 5]);
    sheet.addRow(['8', 'OTRO MANUAL', 'M', 'PZ', 6]);
    const form = new FormData();
    form.append('file', new Blob([await book.xlsx.writeBuffer()]), 'mio.xlsx');
    const up = await jfetch(`${app.base}/api/admin/catalogo`, { method: 'POST', cookie: cookieOf(login.res), form });
    assert.equal(up.res.status, 200);
    assert.equal(await app.count(), 2);
    await app.stop();

    const v2 = seedFile(dir, 'a.json', 'v2', [['1', 'UNO', 1], ['2', 'DOS', 2], ['3', 'TRES', 3]]);
    const logs = [];
    app = await open(dir, v2, { log: (line) => logs.push(line) });
    assert.equal(await app.count(), 2);
    assert.ok(logs.some((line) => /propio catálogo/.test(line)));
    await app.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('la semilla real del CEDIS carga completa y sin costos ni precios', async () => {
  const real = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'seed', 'articulos.json');
  const text = fs.readFileSync(real, 'utf8');
  const payload = JSON.parse(text);
  assert.ok(payload.version);
  assert.equal(payload.articulos.length, payload.total);
  assert.ok(payload.articulos.length > 2714);
  for (const key of Object.keys(payload.articulos[0])) {
    assert.ok(!/costo|precio|importe/i.test(key), key);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  try {
    const app = await open(dir, real);
    assert.equal(await app.count(), payload.articulos.length);
    await app.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
