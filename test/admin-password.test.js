import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, jfetch, cookieOf } from './helpers.js';

async function estado(base) {
  return (await jfetch(`${base}/api/admin/estado`)).data;
}

test('sin ADMIN_PASSWORD: arranca, pide crear contraseña y luego es acceso normal', async () => {
  const ctx = await boot(undefined, { adminPassword: '' });
  try {
    const health = await jfetch(`${ctx.base}/api/health`);
    assert.equal(health.res.status, 200);
    assert.equal(health.data.ok, true);

    let st = await estado(ctx.base);
    assert.equal(st.needsSetup, true);
    assert.equal(st.passwordSource, 'ninguna');

    const early = await jfetch(`${ctx.base}/api/admin/login`, { method: 'POST', body: { password: 'lo-que-sea' } });
    assert.equal(early.res.status, 409);

    const short = await jfetch(`${ctx.base}/api/admin/configurar`, { method: 'POST', body: { password: 'corta', confirm: 'corta', pregunta: '¿En qué ciudad naciste?', respuesta: 'Morelia' } });
    assert.equal(short.res.status, 400);

    const mismatch = await jfetch(`${ctx.base}/api/admin/configurar`, {
      method: 'POST',
      body: { password: 'clave-nueva-1', confirm: 'clave-nueva-2', pregunta: '¿En qué ciudad naciste?', respuesta: 'Morelia' },
    });
    assert.equal(mismatch.res.status, 400);

    const created = await jfetch(`${ctx.base}/api/admin/configurar`, {
      method: 'POST',
      body: { password: 'clave-nueva-1', confirm: 'clave-nueva-1', pregunta: '¿En qué ciudad naciste?', respuesta: 'Morelia' },
    });
    assert.equal(created.res.status, 200);
    const cookie = cookieOf(created.res);
    const yo = await jfetch(`${ctx.base}/api/admin/yo`, { cookie });
    assert.equal(yo.res.status, 200);

    st = await estado(ctx.base);
    assert.equal(st.needsSetup, false);
    assert.equal(st.passwordSource, 'base');

    const again = await jfetch(`${ctx.base}/api/admin/configurar`, {
      method: 'POST',
      body: { password: 'otra-clave-99', confirm: 'otra-clave-99', pregunta: '¿En qué ciudad naciste?', respuesta: 'Morelia' },
    });
    assert.equal(again.res.status, 409);

    const bad = await jfetch(`${ctx.base}/api/admin/login`, { method: 'POST', body: { password: 'incorrecta-xx' } });
    assert.equal(bad.res.status, 401);
    const good = await jfetch(`${ctx.base}/api/admin/login`, { method: 'POST', body: { password: 'clave-nueva-1' } });
    assert.equal(good.res.status, 200);
  } finally {
    await ctx.stop();
  }
});

test('la contraseña creada se guarda cifrada y dos creaciones simultáneas solo dejan una', async () => {
  const ctx = await boot(undefined, { adminPassword: '' });
  try {
    const [a, b] = await Promise.all([
      jfetch(`${ctx.base}/api/admin/configurar`, { method: 'POST', body: { password: 'primera-clave', confirm: 'primera-clave', pregunta: '¿En qué ciudad naciste?', respuesta: 'Morelia' } }),
      jfetch(`${ctx.base}/api/admin/configurar`, { method: 'POST', body: { password: 'segunda-clave', confirm: 'segunda-clave', pregunta: '¿En qué ciudad naciste?', respuesta: 'Morelia' } }),
    ]);
    const statuses = [a.res.status, b.res.status].sort();
    assert.deepEqual(statuses, [200, 409]);
  } finally {
    await ctx.stop();
  }
});

test('el administrador con sesión puede cambiar la contraseña creada en la app', async () => {
  const ctx = await boot(undefined, { adminPassword: '' });
  try {
    const created = await jfetch(`${ctx.base}/api/admin/configurar`, {
      method: 'POST',
      body: { password: 'clave-inicial', confirm: 'clave-inicial', pregunta: '¿En qué ciudad naciste?', respuesta: 'Morelia' },
    });
    const cookie = cookieOf(created.res);

    const noAuth = await jfetch(`${ctx.base}/api/admin/contrasena`, {
      method: 'POST',
      body: { current: 'clave-inicial', password: 'clave-cambiada', confirm: 'clave-cambiada' },
    });
    assert.equal(noAuth.res.status, 401);

    const wrong = await jfetch(`${ctx.base}/api/admin/contrasena`, {
      method: 'POST',
      cookie,
      body: { current: 'no-es-esta', password: 'clave-cambiada', confirm: 'clave-cambiada' },
    });
    assert.equal(wrong.res.status, 403);

    const changed = await jfetch(`${ctx.base}/api/admin/contrasena`, {
      method: 'POST',
      cookie,
      body: { current: 'clave-inicial', password: 'clave-cambiada', confirm: 'clave-cambiada' },
    });
    assert.equal(changed.res.status, 200);

    const old = await jfetch(`${ctx.base}/api/admin/login`, { method: 'POST', body: { password: 'clave-inicial' } });
    assert.equal(old.res.status, 401);
    const fresh = await jfetch(`${ctx.base}/api/admin/login`, { method: 'POST', body: { password: 'clave-cambiada' } });
    assert.equal(fresh.res.status, 200);
  } finally {
    await ctx.stop();
  }
});

test('con ADMIN_PASSWORD definida se mantiene el acceso por variable y no hay creación', async () => {
  const ctx = await boot();
  try {
    const st = await estado(ctx.base);
    assert.equal(st.needsSetup, false);
    assert.equal(st.passwordSource, 'servidor');
    assert.equal(st.canChangePassword, false);

    const setup = await jfetch(`${ctx.base}/api/admin/configurar`, {
      method: 'POST',
      body: { password: 'clave-nueva-1', confirm: 'clave-nueva-1', pregunta: '¿En qué ciudad naciste?', respuesta: 'Morelia' },
    });
    assert.equal(setup.res.status, 409);

    const login = await jfetch(`${ctx.base}/api/admin/login`, { method: 'POST', body: { password: 'clave-prueba' } });
    assert.equal(login.res.status, 200);
    const cookie = cookieOf(login.res);
    const change = await jfetch(`${ctx.base}/api/admin/contrasena`, {
      method: 'POST',
      cookie,
      body: { current: 'clave-prueba', password: 'clave-cambiada', confirm: 'clave-cambiada' },
    });
    assert.equal(change.res.status, 409);
  } finally {
    await ctx.stop();
  }
});

test('en la base solo queda el hash scrypt, no la contraseña', async () => {
  const ctx = await boot(undefined, { adminPassword: '' });
  try {
    await jfetch(`${ctx.base}/api/admin/configurar`, {
      method: 'POST',
      body: { password: 'clave-secreta-xyz', confirm: 'clave-secreta-xyz', pregunta: '¿En qué ciudad naciste?', respuesta: 'Morelia' },
    });
    const Database = (await import('better-sqlite3')).default;
    const path = await import('node:path');
    const raw = new Database(path.join(ctx.dir, 't.sqlite'), { readonly: true });
    const row = raw.prepare("SELECT meta_value FROM app_meta WHERE key = 'admin_password_hash'").get();
    raw.close();
    assert.ok(row.meta_value.startsWith('scrypt$'));
    assert.ok(!row.meta_value.includes('clave-secreta-xyz'));
  } finally {
    await ctx.stop();
  }
});
