import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { boot, cookieOf, jfetch } from './helpers.js';
import { buildDepartmentIndex, suggestDepartment } from '../public/js/department.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

async function login(base) {
  const result = await jfetch(`${base}/api/admin/login`, { method: 'POST', body: { password: 'clave-prueba' } });
  assert.equal(result.res.status, 200);
  return cookieOf(result.res);
}

async function setup(base, catalogPath) {
  const ctx = null;
  void ctx;
  const cookie = await login(base);
  const created = await jfetch(`${base}/api/admin/sesiones`, { method: 'POST', cookie, body: { name: 'Altas', date: '2026-12-18' } });
  const sessionId = created.data.id;
  const tokens = {};
  for (const name of ['Ana', 'Luis']) {
    const p = await jfetch(`${base}/api/admin/sesiones/${sessionId}/participantes`, { method: 'POST', cookie, body: { name, zones: 'Pasillo 1' } });
    tokens[name] = p.data.joinUrl.split('/p/')[1];
    await jfetch(`${base}/api/p/${tokens[name]}/entrar`, { method: 'POST', body: { name } });
  }
  void catalogPath;
  return { cookie, sessionId, ana: tokens.Ana, luis: tokens.Luis };
}

async function workbookFrom(url, cookie) {
  const res = await fetch(url, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /spreadsheet/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
  return { wb, disposition: res.headers.get('content-disposition') };
}

function sheetRows(ws) {
  const headers = ws.getRow(1).values.slice(1);
  const rows = [];
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const obj = {};
    headers.forEach((h, i) => { obj[h] = row.getCell(i + 1).value; });
    rows.push(obj);
  });
  return rows;
}

test('sugerencia de departamento: reglas del CEDIS y coincidencias del catálogo', () => {
  const seed = JSON.parse(fs.readFileSync(path.join(root, 'seed', 'articulos.json'), 'utf8'));
  const index = buildDepartmentIndex(seed.articulos.map((a) => ({ description: a.d, line: a.l })));
  assert.ok(index.lines.includes('FARMACIA'));
  assert.equal(suggestDepartment('Suero oral sabor coco 500 ml', index).line, 'FARMACIA');
  assert.equal(suggestDepartment('SUEROS electrolitos', index).line, 'FARMACIA');
  assert.equal(suggestDepartment('Cajeta de leche 250 g', index).line, 'UNTABLES');
  assert.equal(suggestDepartment('Windex limpiavidrios 1 L', index).line, 'LIMP MULTIUSOS');
  assert.equal(suggestDepartment('Coca cola 600 ml', index).line, 'REFRESCOS');
  assert.equal(suggestDepartment('Shampoo sedal 350 ml', index).line, 'SHAMPOOS');
  assert.equal(suggestDepartment('Papel higiénico suave', index).line, 'PAPEL HIGIENICO');
  assert.equal(suggestDepartment('XYZQW', index).line, '');
  // SUEROX es otra marca (jugos) y no debe activar la regla de suero.
  assert.notEqual(suggestDepartment('SUEROX', index).source, 'regla');
});

test('artículos para dar de alta: registro, consolidación, separación, anulación y Excel', async () => {
  const ctx = await boot();
  try {
    const { cookie, sessionId, ana, luis } = await setup(ctx.base);

    // Conteo normal del catálogo.
    const normal = await jfetch(`${ctx.base}/api/p/${ana}/sync`, {
      method: 'POST',
      body: { lines: [{ clientId: 'ana-normal-01', articleCode: '7501', zone: 'Pasillo 1', qty: 5, inputMode: 'piezas', epoch: 0 }] },
    });
    assert.deepEqual(normal.data.accepted, ['ana-normal-01']);

    // Ana registra un código que no está, en piezas, con departamento y costo.
    const a1 = await jfetch(`${ctx.base}/api/p/${ana}/sync`, {
      method: 'POST',
      body: {
        lines: [{
          clientId: 'ana-alta-0001', articleCode: '7509999999999', description: 'Suero oral sabor coco 500 ml',
          zone: 'Pasillo 1', qty: 6, inputMode: 'piezas', manual: true, department: 'FARMACIA', unitCost: 18.5,
          note: 'caja sin etiqueta', epoch: 0,
        }],
      },
    });
    assert.deepEqual(a1.data.accepted, ['ana-alta-0001'], JSON.stringify(a1.data));

    // Luis registra el mismo código de barras en cajas: se consolida con el de Ana.
    const l1 = await jfetch(`${ctx.base}/api/p/${luis}/sync`, {
      method: 'POST',
      body: {
        lines: [{
          clientId: 'luis-alta-0001', articleCode: '7509999999999', description: 'Suero coco 500',
          zone: 'Bodega', inputMode: 'cajas', qtyBoxes: 2, piecesPerBox: 12, manual: true, unitCost: 0, epoch: 0,
        }],
      },
    });
    assert.deepEqual(l1.data.accepted, ['luis-alta-0001'], JSON.stringify(l1.data));

    // Sin código de barras: dos personas escriben la misma descripción (acentos/mayúsculas distintas).
    const a2 = await jfetch(`${ctx.base}/api/p/${ana}/sync`, {
      method: 'POST',
      body: { lines: [{ clientId: 'ana-alta-0002', articleCode: '', description: 'Cajeta de leche casera', zone: 'Pasillo 1', qty: 3, inputMode: 'piezas', manual: true, epoch: 0 }] },
    });
    assert.deepEqual(a2.data.accepted, ['ana-alta-0002'], JSON.stringify(a2.data));
    const l2 = await jfetch(`${ctx.base}/api/p/${luis}/sync`, {
      method: 'POST',
      body: { lines: [{ clientId: 'luis-alta-0002', articleCode: '', description: 'CAJETA DE LECHE CASÉRA', zone: 'Pasillo 1', qty: 2, inputMode: 'piezas', manual: true, department: 'UNTABLES', epoch: 0 }] },
    });
    assert.deepEqual(l2.data.accepted, ['luis-alta-0002'], JSON.stringify(l2.data));

    // Validaciones.
    const bad = await jfetch(`${ctx.base}/api/p/${ana}/sync`, {
      method: 'POST',
      body: {
        lines: [
          { clientId: 'ana-alta-bad1', articleCode: '', description: '', zone: 'Pasillo 1', qty: 1, manual: true },
          { clientId: 'ana-alta-bad2', articleCode: '', description: 'Windex', zone: 'Pasillo 1', qty: 0, manual: true },
          { clientId: 'ana-alta-bad3', articleCode: '', description: 'Windex', zone: 'Pasillo 1', qty: 1, manual: true, unitCost: -3 },
        ],
      },
    });
    assert.equal(bad.data.accepted.length, 0);
    assert.equal(bad.data.rejected.length, 3);

    // El teléfono recibe lo guardado con departamento y costo.
    const bootAna = await jfetch(`${ctx.base}/api/p/${ana}`);
    const mine = bootAna.data.lines.find((line) => line.clientId === 'ana-alta-0001');
    assert.equal(mine.department, 'FARMACIA');
    assert.equal(mine.unitCost, 18.5);
    assert.equal(mine.note, 'caja sin etiqueta');
    assert.equal(mine.unknown, true);

    // Separado del consolidado del catálogo y de repetidos.
    const cons = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/consolidado`, { cookie });
    assert.deepEqual(cons.data.rows.map((row) => row.code), ['7501']);
    assert.equal(cons.data.rows.some((row) => row.unknown), false);
    const rep = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/repetidos`, { cookie });
    assert.equal(rep.data.repetidos.length, 0);

    const altas = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/no-sistema`, { cookie });
    assert.equal(altas.res.status, 200);
    assert.equal(altas.data.articulos, 2);
    assert.equal(altas.data.total, 4);
    assert.equal(altas.data.piezas, 6 + 24 + 3 + 2);
    const suero = altas.data.resumen.find((row) => row.code === '7509999999999');
    assert.equal(suero.qty, 30);
    assert.equal(suero.boxes, 2);
    assert.deepEqual(suero.departments, ['FARMACIA']);
    assert.ok(suero.costs.includes(18.5));
    assert.equal(suero.participants.length, 2);
    const cajeta = altas.data.resumen.find((row) => row.noCode);
    assert.equal(cajeta.qty, 5);
    assert.equal(cajeta.displayCode, '');
    assert.deepEqual(cajeta.departments, ['UNTABLES']);
    assert.equal(altas.data.capturas.length, 4);

    // Excel principal: catálogo limpio + hojas "Para dar de alta".
    const main = await workbookFrom(`${ctx.base}/api/admin/sesiones/${sessionId}/export.xlsx`, cookie);
    const names = main.wb.worksheets.map((ws) => ws.name);
    assert.ok(names.includes('Para dar de alta'));
    assert.ok(names.includes('Detalle altas'));
    const consRows = sheetRows(main.wb.getWorksheet('Consolidado'));
    assert.deepEqual(consRows.map((row) => row.ARTICULO), ['7501']);
    const detRows = sheetRows(main.wb.getWorksheet('Detalle'));
    assert.equal(detRows.length, 1);
    assert.equal(detRows[0].ARTICULO, '7501');
    const altasRows = sheetRows(main.wb.getWorksheet('Para dar de alta'));
    assert.equal(altasRows.length, 2);
    const sueroX = altasRows.find((row) => row.CODIGO_BARRAS === '7509999999999');
    assert.equal(sueroX.DEPARTAMENTO, 'FARMACIA');
    assert.equal(sueroX.COSTO_UNITARIO, 18.5);
    assert.equal(sueroX.PIEZAS, 30);
    assert.equal(sueroX.CAJAS, 2);
    assert.equal(String(sueroX.PIEZAS_POR_CAJA), '12');
    assert.match(sueroX.NOTAS, /caja sin etiqueta/);
    const cajetaX = altasRows.find((row) => row.CODIGO_BARRAS === '(sin código)');
    assert.equal(cajetaX.DEPARTAMENTO, 'UNTABLES');
    assert.equal(cajetaX.PIEZAS, 5);
    const detAltas = sheetRows(main.wb.getWorksheet('Detalle altas'));
    assert.equal(detAltas.length, 4);
    assert.ok(detAltas.every((row) => 'DEPARTAMENTO' in row && 'COSTO_UNITARIO' in row));

    // Excel independiente para mandar a dar de alta.
    const standalone = await workbookFrom(`${ctx.base}/api/admin/sesiones/${sessionId}/altas.xlsx`, cookie);
    assert.match(standalone.disposition, /Para_dar_de_alta_/);
    assert.deepEqual(standalone.wb.worksheets.map((ws) => ws.name), ['Para dar de alta', 'Detalle altas']);
    assert.equal(sheetRows(standalone.wb.getWorksheet('Para dar de alta')).length, 2);
    const noAuth = await fetch(`${ctx.base}/api/admin/sesiones/${sessionId}/altas.xlsx`);
    assert.equal(noAuth.status, 401);

    // Anular una captura de alta la quita del resumen.
    const target = altas.data.capturas.find((line) => String(line.articleCode).startsWith('SC-') && line.participantName === 'Luis');
    const voided = await jfetch(`${ctx.base}/api/admin/capturas/${target.id}/anular`, { method: 'POST', cookie, body: { reason: 'Duplicado', motivo: 'Duplicado' } });
    assert.equal(voided.res.status, 200, JSON.stringify(voided.data));
    const after = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/no-sistema`, { cookie });
    assert.equal(after.data.total, 3);
    assert.equal(after.data.resumen.find((row) => row.noCode).qty, 3);
    const restored = await jfetch(`${ctx.base}/api/admin/capturas/${target.id}/reactivar`, { method: 'POST', cookie, body: { reason: 'Prueba' } });
    assert.equal(restored.res.status, 200, JSON.stringify(restored.data));
  } finally {
    await ctx.stop();
  }
});

test('altas sin señal respetan el reinicio del inventario (época)', async () => {
  const ctx = await boot();
  try {
    const { cookie, sessionId, ana } = await setup(ctx.base);
    const reset = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/reiniciar`, { method: 'POST', cookie, body: { confirmacion: 'reiniciar' } });
    assert.equal(reset.data.epoch, 1);
    const stale = await jfetch(`${ctx.base}/api/p/${ana}/sync`, {
      method: 'POST',
      body: { lines: [{ clientId: 'ana-alta-vieja', articleCode: '', description: 'Windex vidrios', zone: 'Pasillo 1', qty: 1, manual: true, epoch: 0, capturedAt: '2020-01-01T00:00:00.000Z' }] },
    });
    assert.deepEqual(stale.data.discarded, ['ana-alta-vieja']);
    const fresh = await jfetch(`${ctx.base}/api/p/${ana}/sync`, {
      method: 'POST',
      body: { lines: [{ clientId: 'ana-alta-nueva', articleCode: '', description: 'Windex vidrios', zone: 'Pasillo 1', qty: 1, manual: true, epoch: 1 }] },
    });
    assert.deepEqual(fresh.data.accepted, ['ana-alta-nueva']);
    const altas = await jfetch(`${ctx.base}/api/admin/sesiones/${sessionId}/no-sistema`, { cookie });
    assert.equal(altas.data.total, 1);
    // Sin departamento: el servidor lo sugiere con las reglas del CEDIS.
    assert.equal(altas.data.capturas[0].department, 'LIMP MULTIUSOS');
  } finally {
    await ctx.stop();
  }
});

test('PWA: manifiesto, iconos, botón Instalar app y formulario para dar de alta', async () => {
  const ctx = await boot();
  try {
    const manifest = await fetch(`${ctx.base}/manifest.webmanifest`);
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers.get('content-type'), /manifest\+json/);
    const m = await manifest.json();
    assert.equal(m.display, 'standalone');
    assert.equal(m.theme_color, '#D0181C');
    assert.ok(m.background_color);
    assert.equal(m.scope, '/');
    assert.ok(m.start_url);
    assert.ok(m.name && m.short_name);
    for (const size of ['192x192', '512x512']) assert.ok(m.icons.some((icon) => icon.sizes === size && icon.type === 'image/png'));
    assert.ok(m.icons.some((icon) => icon.purpose === 'maskable'));
    for (const icon of ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png', '/icons/icon-maskable-512.png']) {
      const res = await fetch(`${ctx.base}${icon}`);
      assert.equal(res.status, 200, icon);
      assert.match(res.headers.get('content-type'), /image\/png/);
    }
    const png = Buffer.from(await (await fetch(`${ctx.base}/icons/apple-touch-icon.png`)).arrayBuffer());
    assert.equal(png.readUInt32BE(16), 180);
    assert.equal(png.readUInt32BE(20), 180);

    for (const page of ['/', '/participante.html']) {
      const html = await (await fetch(`${ctx.base}${page}`)).text();
      assert.match(html, /rel="manifest"/, page);
      assert.match(html, /apple-mobile-web-app-capable/, page);
      assert.match(html, /apple-mobile-web-app-status-bar-style/, page);
      assert.match(html, /apple-mobile-web-app-title/, page);
      assert.match(html, /apple-touch-icon/, page);
      assert.match(html, /\/js\/install\.js/, page);
      if (page !== '/') assert.match(html, /data-install-slot/, page);
    }
    const part = await (await fetch(`${ctx.base}/participante.html`)).text();
    assert.match(part, /No está en el sistema/);
    assert.match(part, /id="unkDept"/);
    assert.match(part, /id="unkCost"/);
    const pjs = await (await fetch(`${ctx.base}/participante.js`)).text();
    assert.match(pjs, /Registrar artículo no encontrado/);
    const admin = await (await fetch(`${ctx.base}/admin.js`)).text();
    assert.match(admin, /Para dar de alta/);
    assert.match(admin, /Descargar altas \(Excel\)/);
    const install = await fetch(`${ctx.base}/js/install.js`);
    assert.equal(install.status, 200);
    assert.match(await install.text(), /Instalar app/);
    const sw = await (await fetch(`${ctx.base}/sw.js`)).text();
    assert.match(sw, /supermass-inv-v6/);
    assert.match(sw, /\/js\/install\.js/);
  } finally {
    await ctx.stop();
  }
});
