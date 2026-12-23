import { SIN_CLASIFICAR, buildDepartmentIndex, suggestDepartment } from '/js/department.js';
import { esc } from '/js/text.js';
import { indexCatalog, resolveCode, searchLocal } from '/js/catalog-search.js';
import { createOfflineQueue, summarize } from '/js/offline-queue.js';

const token = location.pathname.split('/').filter(Boolean)[1] || '';
const $ = (sel) => document.querySelector(sel);

const ui = {
  profile: null,
  catalog: null,
  index: null,
  zone: '',
  current: null,
  mode: 'piezas',
  pack: null,
  queue: null,
  storage: null,
  blocked: '',
  flushing: false,
  hadOffline: false,
  epoch: 0,
  conteos: {},
  previo: null,
  pendingSave: null,
};

function toast(message, ms = 2000) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, ms);
}

// Después de guardar: aviso breve (1.5 s) que no bloquea, y el foco vuelve a buscar/escanear.
// Si la cámara está abierta, se queda lista para el siguiente código.
function savedFeedback(message) {
  toast(message, 1500);
  const scannerOpen = !$('#dlgScan').hidden;
  if (scannerOpen) return;
  const active = document.activeElement;
  if (active && active !== $('#q') && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) && !active.closest('#tabBuscar')) {
    active.blur?.();
  }
  if ($('#tabBuscar').hidden) return; // está viendo "Mis conteos"
  try { $('#q').focus({ preventScroll: true }); } catch { $('#q').focus(); }
}

async function checkEpoch(session) {
  const serverEpoch = Number(session?.epoch || 0);
  const stored = Number((await ui.storage.get(`epoch:${token}`)) ?? ui.epoch ?? 0);
  if (serverEpoch > stored) {
    const removed = await ui.queue.applyReset(serverEpoch, session?.resetAt || null);
    if (removed > 0) toast(`El administrador reinició este inventario. Se quitaron ${removed} capturas anteriores.`, 4000);
    ui.conteos = {};
    await ui.storage.set(`conteos:${token}`, null);
  }
  if (serverEpoch >= stored) {
    ui.epoch = serverEpoch;
    await ui.storage.set(`epoch:${token}`, serverEpoch);
  }
}

async function checkParticipantClear(data) {
  const clearedAt = data?.participantClearedAt;
  if (!clearedAt) return;
  const stored = await ui.storage.get(`cleared:${token}`);
  if (stored === clearedAt) return;
  const removed = await ui.queue.applyParticipantClear(clearedAt, data.participantClearedCapture);
  await ui.storage.set(`cleared:${token}`, clearedAt);
  if (removed > 0) toast(`El administrador eliminó tu conteo. Se quitaron ${removed} capturas anteriores; puedes volver a contar.`, 4500);
  refreshCounts().catch(() => {});
}

function fmt(n) {
  return Number(n || 0).toLocaleString('es-MX', { maximumFractionDigits: 3 });
}

function fechaLarga(ymd) {
  const [y, m, d] = String(ymd || '').split('-').map(Number);
  if (!y) return ymd || '';
  return new Date(y, m - 1, d).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' });
}

function beep(ok = true) {
  try { navigator.vibrate?.(ok ? 40 : [60, 40, 60]); } catch { /* sin vibración */ }
}

function unitWord(unit, boxes = false) {
  const name = (unit || '').toUpperCase();
  if (boxes) return 'Cajas';
  if (name === 'KG' || name === 'KGS') return 'Kilos';
  return 'Piezas';
}

function createIdb() {
  const opened = new Promise((resolve, reject) => {
    const request = indexedDB.open('inventario-super-mass', 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('kv')) request.result.createObjectStore('kv');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return {
    async get(key) {
      const db = await opened;
      return new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readonly');
        const request = tx.objectStore('kv').get(key);
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error);
      });
    },
    async set(key, value) {
      const db = await opened;
      return new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
  };
}

function show(id) {
  for (const screen of ['screenJoin', 'screenBlocked', 'screenApp']) {
    $(`#${screen}`).hidden = screen !== id;
  }
  document.body.classList.toggle('with-nav', id === 'screenApp');
}

function showBlocked(message) {
  ui.blocked = message;
  $('#blockedMsg').textContent = message;
  show('screenBlocked');
}

async function renderSync() {
  const items = await ui.queue.list();
  const counts = summarize(items);
  const pill = $('#syncPill');
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (ui.blocked) return;
  if (offline || counts.pending || counts.error) {
    ui.hadOffline = true;
    pill.className = 'sync wait';
    const pending = counts.pending + counts.error;
    pill.textContent = offline
      ? `Sin señal · ${pending} guardado${pending === 1 ? '' : 's'} en el teléfono`
      : `Por enviar: ${pending}. Se sincroniza solo.`;
    return;
  }
  pill.className = 'sync ok';
  pill.textContent = 'Sincronizado con el inventario';
}

async function renderMine() {
  const items = await ui.queue.list();
  const box = $('#myList');
  if (!items.length) {
    box.innerHTML = `<div class="empty"><img src="/brand/massito.png" alt="Massito"><p>Todavía no cuentas productos.</p></div>`;
    return;
  }
  box.innerHTML = items.slice().reverse().map((item) => {
    const stateLabel = item.status === 'void'
      ? 'Anulada'
      : item.sync === 'synced' ? 'En el inventario' : item.sync === 'error' ? (item.error || 'Error') : 'En el teléfono';
    return `<div class="item" style="${item.status === 'void' ? 'opacity:.6' : ''}">
      <div class="grow"><div class="desc">${esc(item.description)}</div>
        <div class="meta">${esc(item.zone)} · ${esc(stateLabel)}${item.inputMode === 'cajas' ? ` · ${fmt(item.qtyBoxes)} cajas` : ''}${item.unknown ? ' · <span class="badge nosys">Para dar de alta</span>' : ''}</div></div>
      <div class="badge">${fmt(item.qty)}</div>
      ${item.status === 'void' ? '' : `<button class="btn danger small" type="button" data-void="${esc(item.clientId)}">Anular</button>`}
    </div>`;
  }).join('');
}

function renderResults() {
  if (!ui.index) return;
  const query = $('#q').value.trim();
  const line = $('#fLinea').value;
  const list = searchLocal(ui.index, query, { line, limit: 40 });
  const box = $('#results');
  if (!query && !line) {
    box.innerHTML = `<div class="empty"><img src="/brand/massito.png" alt="Massito"><p>Busca un producto o escanea su código.</p></div>`;
    $('#resCount').textContent = '';
    return;
  }
  $('#resCount').textContent = list.length ? `${list.length} resultados` : 'Sin resultados';
  box.innerHTML = list.length ? list.map((article) => `<button class="item" type="button" data-code="${esc(article.code)}" style="width:100%;text-align:left">
      <div class="grow"><div class="desc">${esc(article.description)}</div>
        <div class="meta">${esc(article.code)} · ${esc(article.line)} · ${esc(article.unit || 'PZ')}</div></div>
    </button>`).join('') : `<div class="empty"><img src="/brand/massito.png" alt="Massito"><p>No encontré ese producto.</p>
      <button class="btn primary block" type="button" data-notfound>+ Registrar artículo no encontrado</button></div>`;
}

function renderZones() {
  const zones = ui.profile?.participant?.zones || [];
  $('#zoneChips').innerHTML = zones.map((zone) =>
    `<button type="button" data-zone="${esc(zone)}" class="${ui.zone === zone ? 'on' : ''}">${esc(zone)}</button>`).join('');
}

function fillLines() {
  const select = $('#fLinea');
  const current = select.value;
  const lines = ui.index?.lines || [];
  select.innerHTML = `<option value="">Todas</option>${lines.map((line) => `<option>${esc(line)}</option>`).join('')}`;
  select.value = current;
}

async function saveProfileCache() {
  await ui.storage.set(`profile:${token}`, ui.profile);
  await ui.storage.set(`zone:${token}`, ui.zone);
}

function applyCatalog(catalog) {
  ui.catalog = catalog;
  ui.index = indexCatalog({
    articles: (catalog.articulos || []).map((article) => ({ ...article, equivalences: article.equivalences || [] })),
  });
  fillLines();
}

async function loadCatalog(version) {
  const cached = await ui.storage.get('catalog');
  if (cached?.version && cached.version === version) {
    applyCatalog(cached);
    return;
  }
  if (cached) applyCatalog(cached);
  try {
    const res = await fetch(`/api/p/${token}/catalogo`);
    if (!res.ok) return;
    const catalog = await res.json();
    await ui.storage.set('catalog', catalog);
    applyCatalog(catalog);
  } catch { /* se queda el catálogo guardado */ }
}

async function flush() {
  if (ui.flushing || ui.blocked || !ui.queue) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    ui.hadOffline = true;
    await renderSync();
    return;
  }
  const pending = (await ui.queue.pending()).filter((item) => item.status !== 'void').slice(0, 100);
  if (!pending.length) {
    await renderSync();
    return;
  }
  ui.flushing = true;
  const startedOffline = ui.hadOffline || pending.some((item) => item.sync === 'pending');
  try {
    const res = await fetch(`/api/p/${token}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lines: pending }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 403 || res.status === 404) {
      showBlocked(data.error || 'Este enlace ya no sirve.');
      return;
    }
    if (!res.ok) throw new Error(data.error || 'No se pudo enviar');
    await ui.queue.markSynced(data.accepted || []);
    await ui.queue.markRejected((data.rejected || []).filter((entry) => entry.code !== 'reiniciado'));
    const dropped = await ui.queue.dropDiscarded(data.discarded || []);
    if (dropped > 0) toast(`El administrador reinició este inventario. Se quitaron ${dropped} capturas anteriores de tu teléfono.`, 4000);
    if (data.epoch !== undefined) await checkEpoch({ epoch: data.epoch, resetAt: data.resetAt });
    await checkParticipantClear(data);
    await ui.queue.mergeServer(data.lines || []);
    refreshCounts().catch(() => {});
    const left = await ui.queue.pending();
    if (startedOffline && data.accepted?.length && left.length === 0) toast('¡Sincronizado! Lo que contaste sin señal ya está en el inventario.', 2500);
  } catch {
    ui.hadOffline = true;
  } finally {
    ui.flushing = false;
    await renderSync();
    await renderMine();
  }
}


async function enterApp(profile) {
  ui.profile = profile;
  ui.zone = (await ui.storage.get(`zone:${token}`)) || profile.participant.zones?.[0] || '';
  $('#inZone').value = ui.zone;
  $('#hdrTitle').textContent = profile.participant.name || 'Inventario';
  $('#hdrSub').textContent = `${profile.session.name} · ${fechaLarga(profile.session.date)}`;
  renderZones();
  show('screenApp');
  await loadCatalog(profile.catalogVersion);
  await checkEpoch(profile.session);
  await checkParticipantClear(profile);
  await ui.queue.mergeServer(profile.lines || []);
  await loadCachedCounts();
  refreshCounts().catch(() => {});
  renderResults();
  await renderMine();
  await renderSync();
  flush();
}

// ---- Conteo previo: lo que ya se contó de un producto en este inventario ----
const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

function localArticleCode(item) {
  const raw = String(item.articleCode || item.article_code || '').trim();
  if (item.manual || item.unknown) {
    if (!raw) return noCodeKeyLocal(item.description);
    if (ui.index?.byCode.get(raw)) return raw;
    const hit = ui.index ? resolveCode(ui.index, raw) : null;
    return hit ? hit.article.code : raw;
  }
  const hit = ui.index ? resolveCode(ui.index, raw) : null;
  return hit ? hit.article.code : raw;
}

function noCodeKeyLocal(description) {
  // Misma clave que el servidor para artículos sin código (SC- + huella). Se calcula si está disponible.
  return ui.noCodeKeys?.get(String(description || '')) || `DESC:${String(description || '').trim().toUpperCase()}`;
}

async function refreshCounts() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const res = await fetch(`/api/p/${token}/conteos`, { cache: 'no-store' });
    if (!res.ok) return false;
    const data = await res.json();
    ui.conteos = data.conteos || {};
    await ui.storage.set(`conteos:${token}`, { epoch: ui.epoch, conteos: ui.conteos });
    return true;
  } catch {
    return false;
  }
}

async function loadCachedCounts() {
  const cached = await ui.storage.get(`conteos:${token}`);
  if (cached && Number(cached.epoch || 0) === Number(ui.epoch || 0)) ui.conteos = cached.conteos || {};
  else ui.conteos = {};
}

// Suma lo contado: servidor (todas las personas / yo) + lo que está en este teléfono sin enviar.
async function previousCount(article) {
  const code = article.code;
  const server = ui.conteos[code] || { total: 0, mio: 0 };
  let pendingMine = 0;
  const zones = new Map();
  for (const item of await ui.queue.list()) {
    if (item.status === 'void') continue;
    if (localArticleCode(item) !== code) continue;
    const qty = Number(item.qty) || 0;
    if (item.sync !== 'synced') pendingMine += qty;
    if (item.zone) zones.set(item.zone, (zones.get(item.zone) || 0) + qty);
  }
  const mio = round3((Number(server.mio) || 0) + pendingMine);
  const total = round3((Number(server.total) || 0) + pendingMine);
  return { total, mio, otros: round3(Math.max(0, total - mio)), zones: [...zones.entries()] };
}

function unitShort(article, qty) {
  const unit = (article?.unit || '').toUpperCase();
  if (unit === 'KG' || unit === 'KGS') return 'kg';
  return qty === 1 ? 'pza' : 'pzas';
}

function boxesHint(article, qty) {
  const packs = (article?.equivalences || []).filter((item) => Number(item.qty) > 1);
  if (!packs.length || !(qty > 0)) return '';
  const per = Number(packs[0].qty);
  const boxes = qty / per;
  if (boxes < 1) return '';
  return ` (≈ ${fmt(boxes)} ${Math.abs(boxes - 1) < 0.001 ? 'caja' : 'cajas'} de ${fmt(per)})`;
}

function paintPrevious(article, info) {
  const box = $('#cntPrevio');
  if (!box) return;
  if (!info || !(info.total > 0)) {
    box.hidden = true;
    box.className = 'previo';
    box.innerHTML = '';
    return;
  }
  const breakdown = info.otros > 0 && info.mio > 0
    ? ` (tú: ${fmt(info.mio)} · otros: ${fmt(info.otros)})`
    : (info.otros > 0 ? ' (contado por otras personas)' : '');
  const zones = info.zones?.length
    ? `<div class="previo-zonas">Tú lo contaste en: ${info.zones.map(([zone, qty]) => `${esc(zone)} (${fmt(qty)})`).join(', ')}</div>`
    : '';
  box.className = 'previo';
  box.innerHTML = `<div class="previo-total">Ya se contó: ${fmt(info.total)} ${unitShort(article, info.total)}${esc(boxesHint(article, info.total))}${esc(breakdown)}</div>
    ${zones}
    <div class="previo-pregunta">¿Deseas sumar al conteo?</div>`;
  box.hidden = false;
}

let previoSeq = 0;
async function showPrevious(article) {
  const seq = ++previoSeq;
  // Primero con lo guardado (sirve sin señal), luego con datos frescos del servidor.
  let info = await previousCount(article);
  if (seq !== previoSeq || ui.current !== article) return;
  ui.previo = info;
  paintPrevious(article, info);
  const fresh = await refreshCounts();
  if (!fresh || seq !== previoSeq || ui.current !== article) return;
  info = await previousCount(article);
  if (seq !== previoSeq || ui.current !== article) return;
  ui.previo = info;
  paintPrevious(article, info);
}

function openCount(article, qty = 1, equivalence = null) {
  ui.current = article;
  ui.pack = equivalence;
  ui.mode = equivalence ? 'cajas' : ((article.unit || '').toUpperCase() === 'KG' ? 'peso' : 'piezas');
  $('#cntDesc').textContent = article.description;
  $('#cntMeta').textContent = `${article.code} · ${article.line || ''} · ${article.unit || ''}`.replace(/ ·  · /g, ' · ');
  const packs = article.equivalences || [];
  $('#cntEquiv').innerHTML = packs.map((item, index) =>
    `<button type="button" data-pack="${index}">${esc(item.packageName || 'Caja')} = ${fmt(item.qty)}</button>`).join('');
  $('#modeCajas').hidden = packs.length === 0 && !article.unknown;
  $('#cntQty').value = qty;
  paintMode();
  ui.previo = null;
  paintPrevious(article, null);
  $('#dlgCount').hidden = false;
  showPrevious(article).catch(() => {});
}

function paintMode() {
  const boxes = ui.mode === 'cajas';
  $('#modePiezas').className = `btn ${boxes ? 'ghost' : 'primary'}`;
  $('#modeCajas').className = `btn ${boxes ? 'primary' : 'ghost'}`;
  $('#modePiezas').textContent = unitWord(ui.current?.unit, false);
  const qty = Number($('#cntQty').value) || 0;
  if (boxes) {
    const per = Number(ui.pack?.qty) || 0;
    const caja = qty === 1 ? 'caja' : 'cajas';
    $('#cntPreview').textContent = per ? `${fmt(qty)} ${caja} × ${fmt(per)} = ${fmt(qty * per)} piezas` : 'Elige la caja';
  } else {
    const kilos = (ui.current?.unit || '').toUpperCase() === 'KG';
    const word = kilos ? (qty === 1 ? 'kilo' : 'kilos') : (qty === 1 ? 'pieza' : 'piezas');
    $('#cntPreview').textContent = `${fmt(qty)} ${word}`;
  }
}

async function saveCurrent(options = {}) {
  const article = ui.current;
  if (!article) return;
  const zone = $('#inZone').value.trim();
  if (!zone) { toast('Escribe la zona antes de guardar'); $('#inZone').focus(); return; }
  ui.zone = zone;
  await saveProfileCache();
  const amount = Number($('#cntQty').value);
  if (!(amount > 0)) { toast('La cantidad no es válida'); return; }
  const boxes = ui.mode === 'cajas';
  if (boxes && !(Number(ui.pack?.qty) > 0)) { toast('Elige cuántas piezas trae la caja'); return; }
  const line = {
    clientId: crypto.randomUUID(),
    articleCode: article.code,
    description: article.description,
    zone,
    qty: boxes ? amount * Number(ui.pack.qty) : amount,
    qtyBoxes: boxes ? amount : null,
    piecesPerBox: boxes ? Number(ui.pack.qty) : null,
    inputMode: boxes ? 'cajas' : (ui.mode === 'peso' ? 'peso' : 'piezas'),
    unknown: Boolean(article.unknown),
    status: 'active',
    capturedAt: new Date().toISOString(),
    epoch: ui.epoch,
  };
  // Si el producto ya tiene conteo previo, pedir confirmación antes de sumar.
  if (!options.confirmed && !article.unknown) {
    const info = await previousCount(article);
    if (info.total > 0) {
      ui.previo = info;
      paintPrevious(article, info);
      openSumConfirm(article, line, info);
      return;
    }
  }
  await commitLine(line);
}

async function commitLine(line) {
  await ui.queue.enqueue(line);
  $('#dlgSumar').hidden = true;
  $('#dlgCount').hidden = true;
  $('#q').value = '';
  savedFeedback('✓ Guardado');
  await renderMine();
  await renderSync();
  flush();
}

function openSumConfirm(article, line, info) {
  ui.pendingSave = { article, line };
  const add = Number(line.qty) || 0;
  const after = round3(info.total + add);
  $('#sumarMsg').textContent = `Este producto ya tiene ${fmt(info.total)} ${unitShort(article, info.total)} contadas. ¿Deseas sumar ${fmt(add)} ${unitShort(article, add)} al conteo? (Quedaría en ${fmt(after)} ${unitShort(article, after)})`;
  $('#dlgSumar').hidden = false;
  setTimeout(() => $('#btnSumarSi').focus(), 30);
}

let unkMode = 'piezas';

function looksLikeCode(value) {
  return /^[A-Za-z0-9._-]{4,40}$/.test(String(value || '').trim()) && /\d/.test(String(value || ''));
}

function paintUnknown() {
  const boxes = unkMode === 'cajas';
  $('#unkModePiezas').className = `btn ${boxes ? 'ghost' : 'primary'}`;
  $('#unkModeCajas').className = `btn ${boxes ? 'primary' : 'ghost'}`;
  $('#unkQtyLabel').textContent = boxes ? 'Cantidad de cajas' : 'Cantidad en piezas';
  $('#unkPerBoxWrap').hidden = !boxes;
  const qty = Number($('#unkQty').value) || 0;
  const per = Number($('#unkPerBox').value) || 0;
  $('#unkPreview').textContent = boxes && qty > 0 && per > 0
    ? `${fmt(qty)} ${qty === 1 ? 'caja' : 'cajas'} × ${fmt(per)} = ${fmt(qty * per)} piezas`
    : '';
}

function openNotFound({ code = '', description = '' } = {}) {
  $('#unkCodeInput').value = code;
  $('#unkDesc').value = description;
  $('#unkQty').value = 1;
  $('#unkPerBox').value = '';
  $('#unkNote').value = '';
  $('#unkCost').value = '';
  $('#unkError').hidden = true;
  unkDeptManual = false;
  fillDepartments();
  suggestDept();
  unkMode = 'piezas';
  $('#unkZone').textContent = $('#inZone').value.trim() || 'Sin zona (escríbela arriba)';
  paintUnknown();
  $('#dlgUnknown').hidden = false;
  setTimeout(() => { (code ? $('#unkDesc') : $('#unkCodeInput')).focus(); }, 50);
}

function unknownError(message) {
  const el = $('#unkError');
  el.textContent = message;
  el.hidden = false;
}

let unkDeptManual = false;
let deptIndex = null;
let deptIndexFor = null;

function catalogArticles() {
  return ui.index?.articles || (ui.catalog?.articulos || []);
}

function fillDepartments() {
  const articles = catalogArticles();
  if (deptIndexFor !== articles) {
    deptIndex = buildDepartmentIndex(articles);
    deptIndexFor = articles;
  }
  const select = $('#unkDept');
  const lines = [...new Set([...(ui.catalog?.lineas || []), ...deptIndex.lines])].filter((line) => line && line !== 'SYS')
    .sort((a, b) => a.localeCompare(b, 'es'));
  select.innerHTML = [`<option value="${SIN_CLASIFICAR}">${SIN_CLASIFICAR}</option>`,
    ...lines.map((line) => `<option value="${esc(line)}">${esc(line)}</option>`)].join('');
}

function suggestDept() {
  if (unkDeptManual) return;
  const result = suggestDepartment($('#unkDesc').value, deptIndex);
  const select = $('#unkDept');
  const wanted = result.line || SIN_CLASIFICAR;
  if (![...select.options].some((option) => option.value === wanted)) {
    select.insertAdjacentHTML('beforeend', `<option value="${esc(wanted)}">${esc(wanted)}</option>`);
  }
  select.value = wanted;
  $('#unkDeptHint').textContent = result.line
    ? 'Departamento sugerido por la app. Puedes cambiarlo si no es correcto.'
    : 'Elige el departamento si lo conoces.';
}

async function saveUnknown() {
  const code = $('#unkCodeInput').value.trim().replace(/\s+/g, '');
  const description = $('#unkDesc').value.trim();
  const qty = Number($('#unkQty').value);
  const per = Number($('#unkPerBox').value);
  const zone = $('#inZone').value.trim();
  const boxes = unkMode === 'cajas';
  const costText = $('#unkCost').value.trim().replace(',', '.');
  const cost = costText === '' ? null : Number(costText);
  if (code && !/^[A-Za-z0-9._-]{1,40}$/.test(code)) { unknownError('El código solo puede tener letras, números, punto, guion o guion bajo.'); return; }
  if (description.length < 2) { unknownError('Escribe la descripción del producto.'); $('#unkDesc').focus(); return; }
  if (!zone) { unknownError('Escribe la zona (arriba) antes de guardar.'); return; }
  if (!(qty > 0)) { unknownError('La cantidad debe ser mayor que cero.'); return; }
  if (boxes && !(per > 0)) { unknownError('Escribe cuántas piezas trae la caja.'); $('#unkPerBox').focus(); return; }
  if (cost !== null && (!Number.isFinite(cost) || cost < 0)) { unknownError('Revisa el costo unitario.'); $('#unkCost').focus(); return; }
  await ui.queue.enqueue({
    clientId: crypto.randomUUID(),
    articleCode: code,
    description,
    zone,
    qty: boxes ? qty * per : qty,
    qtyBoxes: boxes ? qty : null,
    piecesPerBox: boxes ? per : null,
    inputMode: boxes ? 'cajas' : 'piezas',
    manual: true,
    note: $('#unkNote').value.trim(),
    department: $('#unkDept').value || SIN_CLASIFICAR,
    unitCost: cost,
    unknown: true,
    status: 'active',
    capturedAt: new Date().toISOString(),
    epoch: ui.epoch,
  });
  $('#dlgUnknown').hidden = true;
  $('#q').value = '';
  renderResults();
  savedFeedback('✓ Guardado (no está en el sistema)');
  await renderMine();
  await renderSync();
  flush();
}

function onCode(raw, fromScanner = false) {
  const now = Date.now();
  if (fromScanner && raw === onCode.last && now - onCode.at < 1800) return;
  onCode.last = raw;
  onCode.at = now;
  const hit = ui.index ? resolveCode(ui.index, raw) : null;
  if (!hit) {
    beep(false);
    if (fromScanner) stopScan();
    openNotFound({ code: String(raw || '').trim() });
    return;
  }
  beep(true);
  const quick = $('#scanRapido').checked && fromScanner;
  const known = ui.conteos[hit.article.code];
  if (quick && !(known && known.total > 0)) {
    // También revisar lo pendiente en el teléfono antes de sumar 1 sin preguntar.
    quickSaveIfNotCounted(hit, fromScanner);
    return;
  }
  if (quick) {
    if (fromScanner) stopScan();
    openCount(hit.article, 1, hit.equivalence);
    return;
  }
  if (fromScanner) stopScan();
  openCount(hit.article, 1, hit.equivalence);
}

async function quickSaveIfNotCounted(hit, fromScanner) {
  await refreshCounts();
  const info = await previousCount(hit.article);
  if (info.total > 0) {
    if (fromScanner) await stopScan();
    openCount(hit.article, 1, hit.equivalence);
    return;
  }
  ui.current = hit.article;
  ui.pack = hit.equivalence;
  ui.mode = hit.equivalence ? 'cajas' : 'piezas';
  $('#cntQty').value = 1;
  if (fromScanner) $('#scanMsg').textContent = `+1 ${hit.article.description}`;
  saveCurrent();
}

let scanner = null;
let torchOn = false;
async function startScan() {
  if (!window.isSecureContext) { toast('La cámara pide un enlace https. Puedes escribir el código.'); return; }
  if (!window.Html5Qrcode) { toast('El escáner no cargó. Escribe el código.'); return; }
  $('#dlgScan').hidden = false;
  $('#scanMsg').textContent = 'Apunta al código de barras';
  const formats = window.Html5QrcodeSupportedFormats || {};
  const list = [formats.EAN_13, formats.EAN_8, formats.UPC_A, formats.UPC_E, formats.CODE_128, formats.CODE_39, formats.ITF, formats.QR_CODE].filter((item) => item !== undefined);
  scanner = scanner || new Html5Qrcode('reader', { formatsToSupport: list, useBarCodeDetectorIfSupported: true, verbose: false });
  try {
    await scanner.start({ facingMode: 'environment' }, {
      fps: 12,
      qrbox: (w, h) => ({ width: Math.floor(w * 0.86), height: Math.floor(Math.min(h * 0.45, w * 0.42)) }),
    }, (text) => onCode(text, true), () => {});
    try {
      const caps = scanner.getRunningTrackCameraCapabilities?.();
      $('#btnTorch').hidden = !(caps && caps.torchFeature().isSupported());
    } catch { $('#btnTorch').hidden = true; }
  } catch (error) {
    $('#scanMsg').textContent = 'No se pudo abrir la cámara. Escribe el código.';
  }
}
async function stopScan() {
  $('#dlgScan').hidden = true;
  try { if (scanner?.isScanning) await scanner.stop(); } catch { /* ya cerrado */ }
}

function bind() {
  $('#btnJoin').addEventListener('click', async () => {
    const name = $('#inName').value.trim();
    if (name.length < 2) { toast('Escribe tu nombre'); return; }
    try {
      const res = await fetch(`/api/p/${token}/entrar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 403 || res.status === 404) showBlocked(data.error);
        else toast(data.error || 'No se pudo entrar');
        return;
      }
      await ui.storage.set(`profile:${token}`, data);
      await enterApp(data);
    } catch {
      toast('Necesitas señal para entrar la primera vez');
    }
  });
  $('#inZone').addEventListener('change', async () => {
    ui.zone = $('#inZone').value.trim();
    await saveProfileCache();
    renderZones();
  });
  $('#zoneChips').addEventListener('click', (event) => {
    const button = event.target.closest('[data-zone]');
    if (!button) return;
    ui.zone = button.dataset.zone;
    $('#inZone').value = ui.zone;
    saveProfileCache();
    renderZones();
  });
  let searchTimer;
  $('#q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderResults, 120); });
  $('#q').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const value = $('#q').value.trim();
    const hit = ui.index && resolveCode(ui.index, value);
    if (hit || /^\d{6,14}$/.test(value)) {
      onCode(value);
      $('#q').value = '';
      renderResults();
    }
  });
  $('#fLinea').addEventListener('change', renderResults);
  $('#results').addEventListener('click', (event) => {
    const button = event.target.closest('[data-code]');
    if (!button || !ui.index) return;
    const article = ui.index.byCode.get(button.dataset.code);
    if (article) openCount(article, 1, null);
  });
  $('#navBuscar').addEventListener('click', () => {
    $('#tabBuscar').hidden = false;
    $('#tabMios').hidden = true;
    $('#navBuscar').classList.add('active');
    $('#navMios').classList.remove('active');
  });
  $('#navMios').addEventListener('click', () => {
    $('#tabBuscar').hidden = true;
    $('#tabMios').hidden = false;
    $('#navMios').classList.add('active');
    $('#navBuscar').classList.remove('active');
    renderMine();
  });
  $('#qtyMinus').addEventListener('click', () => { $('#cntQty').value = Math.max(0, (Number($('#cntQty').value) || 0) - 1); paintMode(); });
  $('#qtyPlus').addEventListener('click', () => { $('#cntQty').value = (Number($('#cntQty').value) || 0) + 1; paintMode(); });
  $('#cntQty').addEventListener('input', paintMode);
  $('#modePiezas').addEventListener('click', () => { ui.mode = (ui.current?.unit || '').toUpperCase() === 'KG' ? 'peso' : 'piezas'; paintMode(); });
  $('#modeCajas').addEventListener('click', () => {
    ui.mode = 'cajas';
    if (!ui.pack && ui.current?.equivalences?.length) ui.pack = ui.current.equivalences[0];
    paintMode();
  });
  $('#cntEquiv').addEventListener('click', (event) => {
    const button = event.target.closest('[data-pack]');
    if (!button) return;
    ui.pack = ui.current.equivalences[Number(button.dataset.pack)];
    ui.mode = 'cajas';
    paintMode();
  });
  $('#btnSave').addEventListener('click', saveCurrent);
  $('#btnCountClose').addEventListener('click', () => { $('#dlgCount').hidden = true; $('#dlgSumar').hidden = true; ui.pendingSave = null; });
  $('#btnSumarSi').addEventListener('click', async () => {
    const pending = ui.pendingSave;
    ui.pendingSave = null;
    if (!pending) { $('#dlgSumar').hidden = true; return; }
    await commitLine(pending.line);
  });
  $('#btnSumarNo').addEventListener('click', () => {
    // No guarda nada: se queda la tarjeta abierta para corregir o cancelar.
    ui.pendingSave = null;
    $('#dlgSumar').hidden = true;
  });
  $('#btnScan').addEventListener('click', startScan);
  $('#btnScanClose').addEventListener('click', stopScan);
  $('#btnTorch').addEventListener('click', async () => {
    try {
      torchOn = !torchOn;
      await scanner.getRunningTrackCameraCapabilities().torchFeature().apply(torchOn);
    } catch { toast('La luz no está disponible'); }
  });
  $('#btnUnkSave').addEventListener('click', saveUnknown);
  $('#btnNotFound').addEventListener('click', () => {
    const value = $('#q').value.trim();
    if (looksLikeCode(value)) openNotFound({ code: value });
    else openNotFound({ description: value });
  });
  $('#results').addEventListener('click', (event) => {
    const button = event.target.closest('[data-notfound]');
    if (!button) return;
    const value = $('#q').value.trim();
    if (looksLikeCode(value)) openNotFound({ code: value });
    else openNotFound({ description: value });
  });
  $('#unkModePiezas').addEventListener('click', () => { unkMode = 'piezas'; paintUnknown(); });
  $('#unkModeCajas').addEventListener('click', () => { unkMode = 'cajas'; paintUnknown(); });
  $('#unkQty').addEventListener('input', paintUnknown);
  $('#unkDesc').addEventListener('input', suggestDept);
  $('#unkDept').addEventListener('change', () => {
    unkDeptManual = true;
    $('#unkDeptHint').textContent = 'Departamento elegido por ti.';
  });
  $('#unkPerBox').addEventListener('input', paintUnknown);
  $('#btnUnkClose').addEventListener('click', () => { $('#dlgUnknown').hidden = true; });
  $('#btnDone').addEventListener('click', async () => {
    await flush();
    const pending = await ui.queue.pending();
    if (pending.length) toast('Guardado en el teléfono. Cuando regrese la señal se enviará al inventario.', 2500);
    else toast('¡Listo! Tu conteo ya está en el inventario del CEDIS.', 2500);
  });
  $('#myList').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-void]');
    if (!button) return;
    const clientId = button.dataset.void;
    const items = await ui.queue.list();
    const item = items.find((row) => row.clientId === clientId);
    if (!item || item.status === 'void') return;
    if (item.sync !== 'synced') {
      await ui.queue.remove(clientId);
      toast('Captura quitada');
    } else {
      try {
        const res = await fetch(`/api/p/${token}/capturas/${clientId}/anular`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { toast(data.error || 'No se pudo anular'); return; }
        item.status = 'void';
        item.sync = 'synced';
        await ui.queue.mergeServer([item]);
        toast('Captura anulada');
      } catch { toast('Sin señal. Intenta al reconectar.'); }
    }
    await renderMine();
    await renderSync();
  });
  window.addEventListener('online', () => flush());
  setInterval(() => flush(), 5000);
}

async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  ui.storage = createIdb();
  ui.queue = createOfflineQueue(ui.storage, `queue:${token}`);
  bind();
  const cached = await ui.storage.get(`profile:${token}`);
  try {
    const res = await fetch(`/api/p/${token}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showBlocked(data.error || 'Este enlace no es válido.');
      return;
    }
    await ui.storage.set(`profile:${token}`, data);
    if (!data.participant.joinedAt && data.participant.status !== 'active') {
      $('#joinPill').textContent = `${data.session.name} · ${fechaLarga(data.session.date)}`;
      if (data.participant.name) $('#inName').value = data.participant.name;
      show('screenJoin');
      return;
    }
    if (data.session.status === 'closed') {
      showBlocked('Este inventario ya está cerrado.');
      return;
    }
    await enterApp(data);
  } catch {
    if (cached?.participant?.joinedAt || cached?.participant?.status === 'active') {
      if (cached.session?.status === 'closed') {
        showBlocked('Este inventario ya está cerrado.');
        return;
      }
      await enterApp(cached);
      ui.hadOffline = true;
      await renderSync();
      return;
    }
    showBlocked('Conéctate a la red para entrar la primera vez.');
  }
}

boot();
