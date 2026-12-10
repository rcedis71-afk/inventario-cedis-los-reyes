import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, cookieOf, jfetch } from './helpers.js';
import { createOfflineQueue, createMemoryStorage } from '../public/js/offline-queue.js';

async function setup(base) {
  const login = await jfetch(`${base}/api/admin/login`, { method: 'POST', body: { password: 'clave-prueba' } });
  const cookie = cookieOf(login.res);
  const session = await jfetch(`${base}/api/admin/sesiones`, { method: 'POST', cookie, body: { name: 'Conteo', date: '2026-12-10' } });
  const person = await jfetch(`${base}/api/admin/sesiones/${session.data.id}/participantes`, { method: 'POST', cookie, body: { name: 'Ana', zones: 'Pasillo 1' } });
  const token = person.data.joinUrl.split('/p/')[1];
  await jfetch(`${base}/api/p/${token}/entrar`, { method: 'POST', body: { name: 'Ana' } });
  return { cookie, sessionId: session.data.id, token };
}

const line = (clientId, extra = {}) => ({ clientId, articleCode: '7501', description: 'ARROZ 1KG', zone: 'Pasillo 1', qty: 2, inputMode: 'piezas', capturedAt: new Date().toISOString(), ...extra });

test('reiniciar inventario borra capturas, conserva enlaces y zonas, y deja historial', async () => {
  const ctx = await boot();
  try {
    const { cookie, sessionId, token } = await setup(ctx.base);
    const sync = await jfetch(`${ctx.base}/api/p/${token}/sync`, { method: 'POST', body: { lines: [line('captura-0001', { epoch: 0 }), line('captura-0002', { epoch: 0 })] } });
    assert.deepEqual(sync.data.accepted.sort(), ['captura-0001', 'captura-0002']);

    const noConfirm = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/reiniciar`, { method: 'POST', cookie, body: { confirmacion: 'si' } });
    assert.equal(noConfirm.res.status, 400);
    const noAuth = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/reiniciar`, { method: 'POST', body: { confirmacion: 'REINICIAR' } });
    assert.equal(noAuth.res.status, 401);

    const reset = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/reiniciar`, { method: 'POST', cookie, body: { confirmacion: 'reiniciar' } });
    assert.equal(reset.res.status, 200);
    assert.equal(reset.data.capturasBorradas, 2);
    assert.equal(reset.data.epoch, 1);

    const capturas = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/capturas`, { cookie });
    assert.equal(capturas.data.capturas.length, 0);
    const people = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/participantes`, { cookie });
    assert.equal(people.data.participantes.length, 1);
    assert.deepEqual(people.data.participantes[0].zones, ['Pasillo 1']);
    const boot1 = await jfetch(`${ctx.base}/api/p/${token}`);
    assert.equal(boot1.res.status, 200);
    assert.equal(boot1.data.session.epoch, 1);
    assert.equal(boot1.data.lines.length, 0);

    const hist = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/historial`, { cookie });
    const entry = hist.data.historial.find((event) => event.action === 'inventario.reiniciar');
    assert.ok(entry);
    assert.equal(entry.detail.capturasBorradas, 2);

    // Cola vieja del teléfono (misma captura ya enviada, época 0) no se vuelve a subir.
    const again = await jfetch(`${ctx.base}/api/p/${token}/sync`, { method: 'POST', body: { lines: [line('captura-0001', { epoch: 0 })] } });
    assert.deepEqual(again.data.accepted, []);
    assert.deepEqual(again.data.discarded, ['captura-0001']);
    assert.equal(again.data.rejected[0].code, 'reiniciado');

    // Captura vieja que nunca se había enviado, con época 0.
    const oldPending = await jfetch(`${ctx.base}/api/p/${token}/sync`, {
      method: 'POST',
      body: { lines: [line('captura-0003', { epoch: 0, capturedAt: '2020-01-01T00:00:00.000Z' })] },
    });
    assert.deepEqual(oldPending.data.discarded, ['captura-0003']);

    // Captura nueva después del reinicio (época 1) sí entra.
    const fresh = await jfetch(`${ctx.base}/api/p/${token}/sync`, { method: 'POST', body: { lines: [line('captura-0004', { epoch: 1 })] } });
    assert.deepEqual(fresh.data.accepted, ['captura-0004']);

    // Teléfono sin señal que siguió contando después del reinicio sin enterarse (época 0, hora posterior).
    const later = await jfetch(`${ctx.base}/api/p/${token}/sync`, {
      method: 'POST',
      body: { lines: [line('captura-0005', { epoch: 0, capturedAt: new Date(Date.now() + 1000).toISOString() })] },
    });
    assert.deepEqual(later.data.accepted, ['captura-0005']);
    const after = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/capturas`, { cookie });
    assert.equal(after.data.capturas.length, 2);
  } finally {
    await ctx.stop();
  }
});

test('cola del teléfono: tras reinicio quita lo sincronizado y lo pendiente anterior, conserva lo posterior', async () => {
  const queue = createOfflineQueue(createMemoryStorage(), 'q');
  await queue.enqueue({ clientId: 'aaaaaaaa', epoch: 0, capturedAt: '2026-12-10T10:00:00.000Z' });
  await queue.markSynced(['aaaaaaaa']);
  await queue.enqueue({ clientId: 'bbbbbbbb', epoch: 0, capturedAt: '2026-12-10T10:05:00.000Z' });
  await queue.enqueue({ clientId: 'cccccccc', epoch: 0, capturedAt: '2026-12-10T12:30:00.000Z' });
  const removed = await queue.applyReset(1, '2026-12-10T12:00:00.000Z');
  assert.equal(removed, 2);
  const left = (await queue.list()).map((item) => item.clientId);
  assert.deepEqual(left, ['cccccccc']);
  assert.equal(await queue.dropDiscarded(['cccccccc']), 1);
  assert.equal((await queue.list()).length, 0);
});

test('subir base y cargar el catálogo incluido conservan las capturas', async () => {
  const ctx = await boot();
  try {
    const { cookie, sessionId, token } = await setup(ctx.base);
    await jfetch(`${ctx.base}/api/p/${token}/sync`, { method: 'POST', body: { lines: [line('captura-1001')] } });

    const info = await jfetch(`${ctx.base}/api/admin/catalogo`, { cookie });
    assert.equal(info.res.status, 200);
    assert.equal(info.data.articulos, 4);
    assert.ok(info.data.version);
    assert.equal(info.data.incluido.articulos, 4); // en la prueba, la semilla incluida es el catálogo de prueba

    const noAuth = await jfetch(`${ctx.base}/api/admin/catalogo/incluido`, { method: 'POST', body: {} });
    assert.equal(noAuth.res.status, 401);
    const loaded = await jfetch(`${ctx.base}/api/admin/catalogo/incluido`, { method: 'POST', cookie, body: {} });
    assert.equal(loaded.res.status, 200);
    assert.equal(loaded.data.antes, 4);
    assert.equal(loaded.data.articulos, 4);
    const health = await jfetch(`${ctx.base}/api/health`);
    assert.equal(health.data.articulos, loaded.data.articulos);
    const capturas = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/capturas`, { cookie });
    assert.equal(capturas.data.capturas.length, 1);
    const after = await jfetch(`${ctx.base}/api/admin/catalogo`, { cookie });
    assert.equal(after.data.origen, 'seed');
  } finally {
    await ctx.stop();
  }
});
