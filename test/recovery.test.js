import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createApp } from '../src/app.js';
import { boot, jfetch, cookieOf } from './helpers.js';
import { normalizeAnswer, normalizeCode, generateRecoveryCode } from '../src/recovery.js';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const Q = '¿Cuál es el modelo de tu camioneta?';

async function setupAdmin(base, password = 'clave-inicial-1', respuesta = 'Mazda CX-5') {
  return jfetch(`${base}/api/admin/configurar`, {
    method: 'POST',
    body: { password, confirm: password, pregunta: Q, respuesta },
  });
}
const login = (base, password) => jfetch(`${base}/api/admin/login`, { method: 'POST', body: { password } });

test('normalización de respuesta y código de recuperación', () => {
  assert.equal(normalizeAnswer('  Mazda   CX-5 '), 'mazda cx-5');
  assert.equal(normalizeAnswer('MORELÍA'), 'morelia');
  assert.equal(normalizeCode('sm-abcd-2345'), 'ABCD2345');
  assert.equal(normalizeCode(' ABCD 2345 '), 'ABCD2345');
  for (let i = 0; i < 50; i += 1) assert.match(generateRecoveryCode(), /^SM-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
});

test('primera vez: crear contraseña con pregunta secreta y código de recuperación generado', async () => {
  const ctx = await boot(undefined, { adminPassword: '' });
  try {
    const before = await jfetch(`${ctx.base}/api/admin/recuperacion/estado`);
    assert.equal(before.res.status, 200);
    assert.equal(before.data.disponible, false);
    assert.equal(before.data.configurada, false);

    const noQuestion = await jfetch(`${ctx.base}/api/admin/configurar`, {
      method: 'POST', body: { password: 'clave-inicial-1', confirm: 'clave-inicial-1' },
    });
    assert.equal(noQuestion.res.status, 400);
    const shortAnswer = await jfetch(`${ctx.base}/api/admin/configurar`, {
      method: 'POST', body: { password: 'clave-inicial-1', confirm: 'clave-inicial-1', pregunta: Q, respuesta: 'ab' },
    });
    assert.equal(shortAnswer.res.status, 400);
    const spaced = await jfetch(`${ctx.base}/api/admin/configurar`, {
      method: 'POST', body: { password: ' clave-inicial-1', confirm: ' clave-inicial-1', pregunta: Q, respuesta: 'Mazda' },
    });
    assert.equal(spaced.res.status, 400);
    assert.match(spaced.data.error, /espacios/);
    assert.equal((await jfetch(`${ctx.base}/api/admin/estado`)).data.needsSetup, true, 'no se creó contraseña');

    const created = await setupAdmin(ctx.base);
    assert.equal(created.res.status, 200);
    assert.equal(created.data.recuperacion.pregunta, Q);
    assert.match(created.data.recuperacion.codigo, /^SM-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    const status = await jfetch(`${ctx.base}/api/admin/recuperacion/estado`);
    assert.equal(status.data.disponible, true);
    assert.equal(status.data.pregunta, Q);
    assert.equal(status.data.tienePregunta, true);
    assert.equal(status.data.tieneCodigo, true);
    assert.doesNotMatch(status.text, /scrypt|hash|Mazda/i, 'no expone hashes ni respuestas');
    assert.equal(status.res.headers.get('cache-control'), 'no-store');

    const raw = new Database(path.join(ctx.dir, 't.sqlite'), { readonly: true });
    const rows = Object.fromEntries(raw.prepare('SELECT key, meta_value FROM app_meta').all().map((r) => [r.key, r.meta_value]));
    raw.close();
    assert.ok(rows.admin_recovery_answer_hash.startsWith('scrypt$'));
    assert.ok(rows.admin_recovery_code_hash.startsWith('scrypt$'));
    assert.ok(!rows.admin_recovery_answer_hash.toLowerCase().includes('mazda'));
    assert.ok(!Object.values(rows).some((v) => String(v).includes(created.data.recuperacion.codigo)));

    // Espacios al inicio/final al entrar: aviso claro.
    const edge = await login(ctx.base, 'clave-inicial-1 ');
    assert.equal(edge.res.status, 401);
    assert.match(edge.data.error, /espacios/);
    assert.equal((await login(ctx.base, 'clave-inicial-1')).res.status, 200);
  } finally {
    await ctx.stop();
  }
});

test('restablecer con pregunta secreta: sin distinguir mayúsculas ni acentos; sesiones cerradas', async () => {
  const ctx = await boot(undefined, { adminPassword: '' });
  try {
    const created = await setupAdmin(ctx.base, 'clave-inicial-1', 'Morelia Michoacán');
    const cookieSetup = cookieOf(created.res);
    const other = await login(ctx.base, 'clave-inicial-1');
    const cookieOther = cookieOf(other.res);
    assert.equal((await jfetch(`${ctx.base}/api/admin/yo`, { cookie: cookieOther })).res.status, 200);

    const mismatch = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST',
      body: { metodo: 'pregunta', respuesta: 'morelia michoacan', password: 'clave-nueva-22', confirm: 'clave-nueva-23' },
    });
    assert.equal(mismatch.res.status, 400);

    const wrong = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST',
      body: { metodo: 'pregunta', respuesta: 'Guadalajara', password: 'clave-nueva-22', confirm: 'clave-nueva-22' },
    });
    assert.equal(wrong.res.status, 401);
    assert.equal((await login(ctx.base, 'clave-inicial-1')).res.status, 200, 'respuesta incorrecta no cambia nada');

    const reset = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST',
      body: { metodo: 'pregunta', respuesta: '  MORELIA   michoacan ', password: 'clave-nueva-22', confirm: 'clave-nueva-22' },
    });
    assert.equal(reset.res.status, 200);
    assert.equal(reset.data.codigoNuevo, null, 'con pregunta el código no cambia');
    const cookieReset = cookieOf(reset.res);
    assert.equal((await jfetch(`${ctx.base}/api/admin/yo`, { cookie: cookieReset })).res.status, 200, 'entra con la sesión nueva');

    assert.equal((await jfetch(`${ctx.base}/api/admin/yo`, { cookie: cookieSetup })).res.status, 401, 'sesión de creación cerrada');
    assert.equal((await jfetch(`${ctx.base}/api/admin/yo`, { cookie: cookieOther })).res.status, 401, 'otra sesión cerrada');
    assert.equal((await login(ctx.base, 'clave-inicial-1')).res.status, 401, 'la contraseña anterior ya no sirve');
    assert.equal((await login(ctx.base, 'clave-nueva-22')).res.status, 200, 'la nueva sirve');

    // El código original sigue sirviendo después de usar la pregunta.
    const byCode = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST',
      body: { metodo: 'codigo', codigo: created.data.recuperacion.codigo, password: 'clave-nueva-33', confirm: 'clave-nueva-33' },
    });
    assert.equal(byCode.res.status, 200);
  } finally {
    await ctx.stop();
  }
});

test('restablecer con código de recuperación: código incorrecto 401 y el válido genera uno nuevo', async () => {
  const ctx = await boot(undefined, { adminPassword: '' });
  try {
    const created = await setupAdmin(ctx.base);
    const code = created.data.recuperacion.codigo;
    const cookieSetup = cookieOf(created.res);

    const wrong = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST',
      body: { metodo: 'codigo', codigo: 'SM-ZZZZ-ZZZZ', password: 'clave-codigo-44', confirm: 'clave-codigo-44' },
    });
    assert.equal(wrong.res.status, 401);

    const ok = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST',
      body: { metodo: 'codigo', codigo: code.toLowerCase().replace(/-/g, ' '), password: 'clave-codigo-44', confirm: 'clave-codigo-44' },
    });
    assert.equal(ok.res.status, 200);
    assert.match(ok.data.codigoNuevo, /^SM-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.notEqual(ok.data.codigoNuevo, code);
    assert.equal((await jfetch(`${ctx.base}/api/admin/yo`, { cookie: cookieSetup })).res.status, 401);
    assert.equal((await login(ctx.base, 'clave-inicial-1')).res.status, 401);
    assert.equal((await login(ctx.base, 'clave-codigo-44')).res.status, 200);

    const reused = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST',
      body: { metodo: 'codigo', codigo: code, password: 'clave-codigo-55', confirm: 'clave-codigo-55' },
    });
    assert.equal(reused.res.status, 401, 'el código usado ya no sirve');
    const fresh = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST',
      body: { metodo: 'codigo', codigo: ok.data.codigoNuevo, password: 'clave-codigo-66', confirm: 'clave-codigo-66' },
    });
    assert.equal(fresh.res.status, 200);
    assert.equal((await login(ctx.base, 'clave-codigo-66')).res.status, 200);

    const badMethod = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST', body: { metodo: 'otro', password: 'clave-codigo-77', confirm: 'clave-codigo-77' },
    });
    assert.equal(badMethod.res.status, 400);
  } finally {
    await ctx.stop();
  }
});

test('restablecer: máximo 10 intentos fallidos por 15 minutos', async () => {
  const ctx = await boot(undefined, { adminPassword: '' });
  try {
    await setupAdmin(ctx.base);
    for (let i = 0; i < 10; i += 1) {
      const r = await jfetch(`${ctx.base}/api/admin/restablecer`, {
        method: 'POST', body: { metodo: 'pregunta', respuesta: `mala-${i}`, password: 'clave-nueva-22', confirm: 'clave-nueva-22' },
      });
      assert.equal(r.res.status, 401);
    }
    const blocked = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST', body: { metodo: 'pregunta', respuesta: 'Mazda CX-5', password: 'clave-nueva-22', confirm: 'clave-nueva-22' },
    });
    assert.equal(blocked.res.status, 429);
    assert.equal((await login(ctx.base, 'clave-inicial-1')).res.status, 200);
  } finally {
    await ctx.stop();
  }
});

test('panel: cambiar pregunta/respuesta y generar código nuevo con sesión', async () => {
  const ctx = await boot(undefined, { adminPassword: '' });
  try {
    const created = await setupAdmin(ctx.base);
    const cookie = cookieOf(created.res);
    const oldCode = created.data.recuperacion.codigo;

    assert.equal((await jfetch(`${ctx.base}/api/admin/recuperacion`)).res.status, 401);
    assert.equal((await jfetch(`${ctx.base}/api/admin/recuperacion/codigo`, { method: 'POST', body: {} })).res.status, 401);
    assert.equal((await jfetch(`${ctx.base}/api/admin/recuperacion/pregunta`, { method: 'POST', body: { pregunta: Q, respuesta: 'otra' } })).res.status, 401);

    const info = await jfetch(`${ctx.base}/api/admin/recuperacion`, { cookie });
    assert.equal(info.res.status, 200);
    assert.equal(info.data.pregunta, Q);
    assert.doesNotMatch(info.text, /scrypt/i);

    const changed = await jfetch(`${ctx.base}/api/admin/recuperacion/pregunta`, {
      method: 'POST', cookie, body: { pregunta: '¿Cómo se llama tu primera sucursal?', respuesta: 'Los Reyes' },
    });
    assert.equal(changed.res.status, 200);
    assert.equal((await jfetch(`${ctx.base}/api/admin/recuperacion/estado`)).data.pregunta, '¿Cómo se llama tu primera sucursal?');

    const oldAnswer = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST', body: { metodo: 'pregunta', respuesta: 'Mazda CX-5', password: 'clave-nueva-22', confirm: 'clave-nueva-22' },
    });
    assert.equal(oldAnswer.res.status, 401);
    const newAnswer = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST', body: { metodo: 'pregunta', respuesta: 'los reyes', password: 'clave-nueva-22', confirm: 'clave-nueva-22' },
    });
    assert.equal(newAnswer.res.status, 200);
    const relogin = await login(ctx.base, 'clave-nueva-22');
    const cookie2 = cookieOf(relogin.res);

    const regen = await jfetch(`${ctx.base}/api/admin/recuperacion/codigo`, { method: 'POST', cookie: cookie2, body: {} });
    assert.equal(regen.res.status, 200);
    assert.match(regen.data.codigo, /^SM-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const oldCodeTry = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST', body: { metodo: 'codigo', codigo: oldCode, password: 'clave-nueva-33', confirm: 'clave-nueva-33' },
    });
    assert.equal(oldCodeTry.res.status, 401);
    const newCodeTry = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST', body: { metodo: 'codigo', codigo: regen.data.codigo, password: 'clave-nueva-33', confirm: 'clave-nueva-33' },
    });
    assert.equal(newCodeTry.res.status, 200);
  } finally {
    await ctx.stop();
  }
});

test('con ADMIN_PASSWORD definida la recuperación queda desactivada', async () => {
  const ctx = await boot();
  try {
    const status = await jfetch(`${ctx.base}/api/admin/recuperacion/estado`);
    assert.equal(status.data.disponible, false);
    assert.match(status.data.motivo, /ADMIN_PASSWORD/);
    const reset = await jfetch(`${ctx.base}/api/admin/restablecer`, {
      method: 'POST', body: { metodo: 'codigo', codigo: 'SM-AAAA-AAAA', password: 'clave-nueva-22', confirm: 'clave-nueva-22' },
    });
    assert.equal(reset.res.status, 409);
    const login = await jfetch(`${ctx.base}/api/admin/login`, { method: 'POST', body: { password: 'clave-prueba' } });
    const panel = await jfetch(`${ctx.base}/api/admin/recuperacion`, { cookie: cookieOf(login.res) });
    assert.equal(panel.data.disponible, false);
  } finally {
    await ctx.stop();
  }
});

test('restablecer acceso por token conserva datos y deja crear contraseña con recuperación', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-reset-'));
  let app;
  const open = async (token) => {
    const made = await createApp({
      adminPassword: '', sessionSecret: 'secreto-de-prueba', sqlitePath: path.join(dir, 'r.sqlite'),
      catalogPath: path.join(root, 'seed', 'articulos.json'), databaseUrl: '', resetAdminPasswordToken: token, logger: { log() {} },
    });
    const server = made.app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    return {
      base: `http://127.0.0.1:${server.address().port}`,
      db: made.db,
      async stop() { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); await made.close(); },
    };
  };
  try {
    app = await open('');
    const created = await setupAdmin(app.base);
    assert.equal(created.res.status, 200);
    const articles = (await app.db.get('SELECT COUNT(*) AS n FROM articles')).n;
    await app.stop();
    app = await open('2026-12-21-1');
    assert.equal((await jfetch(`${app.base}/api/admin/estado`)).data.needsSetup, true);
    assert.equal((await app.db.get('SELECT COUNT(*) AS n FROM articles')).n, articles);
    const again = await setupAdmin(app.base, 'clave-despues-reset', 'Otra respuesta');
    assert.equal(again.res.status, 200);
    assert.match(again.data.recuperacion.codigo, /^SM-/);
    const status = await jfetch(`${app.base}/api/admin/recuperacion/estado`);
    assert.equal(status.data.disponible, true);
  } finally {
    try { await app?.stop(); } catch { /* ya cerrado */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('interfaz: usuario oculto, botón Mostrar/Ocultar, ¿Olvidaste tu contraseña? y service worker v7', async () => {
  const ctx = await boot(undefined, { adminPassword: '' });
  try {
    const html = await (await fetch(`${ctx.base}/`)).text();
    assert.match(html, /<input[^>]*name="username"[^>]*autocomplete="username"|<input[^>]*autocomplete="username"[^>]*name="username"/);
    assert.match(html, /data-action="toggle-password"/);
    assert.match(html, /Mostrar/);
    assert.match(html, /¿Olvidaste tu contraseña\?/);
    const js = await (await fetch(`${ctx.base}/admin.js`)).text();
    const forms = ['login', 'setup', 'reset-password', 'change-password'];
    for (const action of forms) assert.match(js, new RegExp(`data-action="${action}"`), action);
    assert.equal((js.match(/\$\{USERNAME_FIELD\}/g) || []).length, 4, 'usuario oculto en los 4 formularios');
    assert.match(js, /name="username" value="administrador" autocomplete="username" readonly tabindex="-1"/);
    assert.match(js, /'current-password'/);
    assert.match(js, /'new-password'/);
    assert.match(js, /Ocultar/);
    for (const text of ['Restablecer contraseña', 'Con pregunta secreta', 'Con código de recuperación', 'Copiar código', 'Descargar respaldo (.txt)', 'Recuperación de contraseña', 'Escribir mi propia pregunta', '¿Cuál es el modelo de tu camioneta?']) {
      assert.ok(js.includes(text), text);
    }
    const pwFields = (js.match(/pwField\(/g) || []).length;
    assert.ok(pwFields >= 9, `campos con botón Mostrar: ${pwFields}`);
    const css = await (await fetch(`${ctx.base}/styles.css`)).text();
    assert.match(css, /\.sr-username/);
    assert.doesNotMatch(css, /\.sr-username[^}]*display:\s*none/);
    const sw = await (await fetch(`${ctx.base}/sw.js`)).text();
    assert.match(sw, /supermass-inv-v7/);
  } finally {
    await ctx.stop();
  }
});
