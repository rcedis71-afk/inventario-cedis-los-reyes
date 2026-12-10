import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

export const fixture = {
  articulos: [
    { a: '7501', d: 'ARROZ 1KG', l: 'ABARROTES', u: 'PZ', e: 100 },
    { a: '7502', d: 'FRIJOL 1KG', l: 'ABARROTES', u: 'PZ', e: 50 },
    { a: '7503', d: 'AZUCAR', l: 'ABARROTES', u: 'KG', e: 20 },
    { a: '041789', d: 'JUGO LATA', l: 'JUGOS', u: 'PZ', e: 987654.321 },
  ],
  equivalencias: [
    { a: '7501', k: '17501', q: 12, emp: 'CAJA CON 12', u: 'CAJA' },
  ],
};

export async function boot(catalog = fixture, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-'));
  const catalogPath = extra.catalogPath || path.join(dir, 'articulos.json');
  if (!extra.catalogPath) fs.writeFileSync(catalogPath, JSON.stringify(catalog));
  const { app, close } = await createApp({
    adminPassword: extra.adminPassword ?? 'clave-prueba',
    sessionSecret: 'secreto-de-prueba',
    sqlitePath: path.join(dir, 't.sqlite'),
    catalogPath,
    databaseUrl: '',
    nodeEnv: 'test',
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    dir,
    async stop() {
      await new Promise((resolve) => server.close(resolve));
      await close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function jfetch(url, { method = 'GET', cookie, body, form } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(url, { method, headers, body: payload });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { res, data, text };
}

export function cookieOf(res) {
  const list = res.headers.getSetCookie?.() || [];
  return list.map((item) => item.split(';')[0]).join('; ');
}
