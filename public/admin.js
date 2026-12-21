import { esc } from '/js/text.js';

const state = {
  me: false,
  view: 'login',
  sessions: [],
  sessionId: null,
  tab: 'resumen',
  resumen: null,
  participants: [],
  consolidado: [],
  repetidos: [],
  noSistema: null,
  sinContar: { total: 0, rows: [] },
  capturas: [],
  historial: [],
  catalogo: null,
  resetText: '',
  uploadMsg: '',
  uploadStatus: null,
  uploadAlert: null,
  uploading: false,
  needsSetup: false,
  canChangePassword: false,
  q: '',
  linea: '',
  error: '',
  modal: null,
  refocus: '',
  recovery: null,
  recoveryReveal: null,
  afterReveal: null,
  recoveryAdmin: null,
  recoveryMsg: '',
};

const $ = (sel) => document.querySelector(sel);
const app = $('#app');

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 2200);
}

function fmt(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return '—';
  return x.toLocaleString('es-MX', { maximumFractionDigits: 3 });
}

function fechaLarga(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return ymd;
  return new Date(y, m - 1, d).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' });
}

function hora(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(path, { method: options.method || 'GET', headers, body, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.me) {
    state.me = false;
    state.view = 'login';
    paint();
  }
  if (!res.ok) throw new Error(data.error || 'No se pudo completar');
  return data;
}

function header(extra = '') {
  return `<header class="top">
    <div class="logo-chip"><img src="/brand/logo-supermass.png" alt="Super Mass"></div>
    <div class="titles"><strong>Inventario Super Mass</strong><span class="sub">CEDIS Los Reyes</span></div>
    <span class="calc-slot" data-calc-slot></span>
    <span class="install-slot" data-install-slot></span>
    ${extra}
  </header>`;
}

// Campo de usuario oculto: Chrome/Edge asocian la contraseña guardada al usuario fijo "administrador".
const USERNAME_FIELD = '<input class="sr-username" type="text" name="username" value="administrador" autocomplete="username" readonly tabindex="-1" aria-hidden="true">';

const PRESET_QUESTIONS = [
  '¿Cuál es el modelo de tu camioneta?',
  '¿Cómo se llama tu primera sucursal?',
  '¿En qué ciudad naciste?',
];

let pwSeq = 0;
function pwField(label, name, autocomplete, extra = 'required') {
  pwSeq += 1;
  const id = `pw-${name}-${pwSeq}`;
  return `<label for="${id}">${label}
      <span class="pw-wrap">
        <input id="${id}" name="${name}" type="password" autocomplete="${autocomplete}" ${extra}>
        <button class="pw-toggle" type="button" data-action="toggle-password" data-target="${id}" aria-controls="${id}" aria-pressed="false" aria-label="Mostrar ${esc(label.toLowerCase())}"><span aria-hidden="true">👁</span> Mostrar</button>
      </span>
    </label>`;
}

function questionFields(prefix, current = '') {
  const isPreset = !current || PRESET_QUESTIONS.includes(current);
  const selected = current && !PRESET_QUESTIONS.includes(current) ? '__otra__' : (current || PRESET_QUESTIONS[0]);
  return `<label>Pregunta secreta de recuperación
      <select name="pregunta_sel" data-question-select="${prefix}">
        ${PRESET_QUESTIONS.map((q) => `<option value="${esc(q)}" ${selected === q ? 'selected' : ''}>${esc(q)}</option>`).join('')}
        <option value="__otra__" ${selected === '__otra__' ? 'selected' : ''}>Escribir mi propia pregunta</option>
      </select>
    </label>
    <label data-own-question="${prefix}" ${isPreset ? 'hidden' : ''}>Escribe tu pregunta
      <input name="pregunta_propia" maxlength="160" value="${esc(isPreset ? '' : current)}" placeholder="Ej. ¿Cómo se llama mi perro?" ${isPreset ? '' : 'required'}>
    </label>
    ${pwField('Respuesta secreta', 'respuesta', 'off', 'required minlength="3" autocapitalize="off" spellcheck="false"')}
    <p class="muted">No importan mayúsculas, acentos ni espacios de más.</p>`;
}

function questionFromForm(data) {
  return data.pregunta_sel === '__otra__' ? String(data.pregunta_propia || '') : String(data.pregunta_sel || '');
}

function edgeSpaces(value) {
  return typeof value === 'string' && value !== value.trim();
}

function loginView() {
  return `<section class="login">${header()}
    <main>
      <img class="brand-logo" src="/brand/logo-supermass.png" alt="Super Mass">
      <h1>Inventario Super Mass</h1>
      <p class="lead">CEDIS Los Reyes · solo administrador</p>
      ${state.error ? `<div class="error">${esc(state.error)}</div>` : ''}
      <form data-action="login" method="post" action="/api/admin/login" autocomplete="on">
        ${USERNAME_FIELD}
        ${pwField('Contraseña', 'password', 'current-password', 'required minlength="8"')}
        <button class="btn primary block" type="submit">Entrar</button>
      </form>
      <p class="forgot-row"><button class="text-btn forgot-btn" type="button" data-action="forgot">¿Olvidaste tu contraseña?</button></p>
      <div class="empty"><img src="/brand/massito.png" alt="Massito, mascota de Super Mass"></div>
    </main>
    <footer class="foot">SUPER MAR MASS · CEDIS LOS REYES · ALMACÉN E INVENTARIOS</footer>
  </section>`;
}

function setupView() {
  return `<section class="login">${header()}
    <main>
      <img class="brand-logo" src="/brand/logo-supermass.png" alt="Super Mass">
      <h1>Crear contraseña de administrador</h1>
      <p class="lead">Elige la contraseña del administrador (mínimo 8 caracteres, sin espacios al inicio ni al final). Si tu navegador pregunta si quieres guardarla, acepta.</p>
      ${state.error ? `<div class="error">${esc(state.error)}</div>` : ''}
      <form data-action="setup" method="post" action="/api/admin/configurar" autocomplete="on">
        ${USERNAME_FIELD}
        ${pwField('Nueva contraseña', 'password', 'new-password', 'required minlength="8"')}
        ${pwField('Confirmar contraseña', 'confirm', 'new-password', 'required minlength="8"')}
        <h2 class="sub-title">Recuperación de contraseña</h2>
        <p class="muted">Elige una pregunta secreta y tu respuesta. Si algún día olvidas la contraseña, podrás restablecerla con esta respuesta o con el código de recuperación que te daremos al terminar.</p>
        ${questionFields('setup')}
        <button class="btn primary block" type="submit">Guardar y entrar</button>
      </form>
      <div class="empty"><img src="/brand/massito.png" alt="Massito, mascota de Super Mass"></div>
    </main>
    <footer class="foot">SUPER MAR MASS · CEDIS LOS REYES · ALMACÉN E INVENTARIOS</footer>
  </section>`;
}

function resetView() {
  const info = state.recovery;
  let body;
  if (!info) {
    body = '<p class="muted">Cargando…</p>';
  } else if (!info.disponible) {
    body = `<div class="error">${esc(info.motivo || (info.configurada === false
      ? 'Todavía no hay contraseña de administrador. Crea una primero.'
      : 'No hay pregunta secreta ni código de recuperación guardados. Pide que se restablezca el acceso y vuelve a crear tu contraseña.'))}</div>`;
  } else {
    const canQ = Boolean(info.tienePregunta);
    const canC = Boolean(info.tieneCodigo);
    let metodo = info.metodo || (canQ ? 'pregunta' : 'codigo');
    if (metodo === 'pregunta' && !canQ) metodo = 'codigo';
    if (metodo === 'codigo' && !canC) metodo = 'pregunta';
    body = `<div class="method-tabs" role="tablist">
        ${canQ ? `<button type="button" role="tab" data-action="reset-method" data-method="pregunta" class="${metodo === 'pregunta' ? 'active' : ''}">Con pregunta secreta</button>` : ''}
        ${canC ? `<button type="button" role="tab" data-action="reset-method" data-method="codigo" class="${metodo === 'codigo' ? 'active' : ''}">Con código de recuperación</button>` : ''}
      </div>
      <form data-action="reset-password" method="post" action="/api/admin/restablecer" autocomplete="on">
        ${USERNAME_FIELD}
        <input type="hidden" name="metodo" value="${metodo}">
        ${metodo === 'pregunta'
          ? `<p class="secret-question"><b>Tu pregunta secreta:</b><br>${esc(info.pregunta || '')}</p>
             ${pwField('Respuesta secreta', 'respuesta', 'off', 'required minlength="3" autocapitalize="off" spellcheck="false"')}`
          : `<label>Código de recuperación
               <input name="codigo" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" required placeholder="SM-XXXX-XXXX">
             </label>
             <p class="muted">Es el código SM-XXXX-XXXX que guardaste al crear tu contraseña o desde el panel.</p>`}
        ${pwField('Nueva contraseña', 'password', 'new-password', 'required minlength="8"')}
        ${pwField('Confirmar nueva contraseña', 'confirm', 'new-password', 'required minlength="8"')}
        <button class="btn primary block" type="submit">Restablecer y entrar</button>
      </form>`;
  }
  return `<section class="login">${header()}
    <main>
      <h1>Restablecer contraseña</h1>
      <p class="lead">Puedes usar tu pregunta secreta o tu código de recuperación.</p>
      ${state.error ? `<div class="error">${esc(state.error)}</div>` : ''}
      ${body}
      <p class="forgot-row"><button class="text-btn" type="button" data-action="back-login">← Volver a entrar</button></p>
    </main>
    <footer class="foot">SUPER MAR MASS · CEDIS LOS REYES · ALMACÉN E INVENTARIOS</footer>
  </section>`;
}

function recoveryRevealView() {
  const r = state.recoveryReveal || {};
  return `<section class="login">${header()}
    <main>
      <h1>${esc(r.titulo || 'Tu código de recuperación')}</h1>
      <p class="lead">Guárdalo en un lugar seguro. Con este código o con tu pregunta secreta${r.pregunta ? ` (“${esc(r.pregunta)}”)` : ''} puedes restablecer tu contraseña cuando quieras.</p>
      <div class="code-box" id="recoveryCode" aria-label="Código de recuperación">${esc(r.codigo || '')}</div>
      <div class="actions">
        <button class="btn yellow" type="button" data-action="copy-code">Copiar código</button>
        <button class="btn ghost" type="button" data-action="download-code">Descargar respaldo (.txt)</button>
      </div>
      <p class="muted">Si usas el código para restablecer tu contraseña, se generará uno nuevo y este dejará de servir.</p>
      <button class="btn primary block" type="button" data-action="reveal-done">Ya lo guardé, continuar</button>
    </main>
    <footer class="foot">SUPER MAR MASS · CEDIS LOS REYES · ALMACÉN E INVENTARIOS</footer>
  </section>`;
}

function passwordCard() {
  if (!state.canChangePassword) return '';
  return `<form class="card" data-action="change-password" method="post" action="/api/admin/contrasena" autocomplete="on">
      <h2>Cambiar contraseña de administrador</h2>
      ${USERNAME_FIELD}
      ${pwField('Contraseña actual', 'current', 'current-password')}
      ${pwField('Nueva contraseña', 'password', 'new-password', 'required minlength="8"')}
      ${pwField('Confirmar nueva contraseña', 'confirm', 'new-password', 'required minlength="8"')}
      <button class="btn ghost block" type="submit">Cambiar contraseña</button>
    </form>`;
}

function recoveryCard() {
  if (!state.canChangePassword) return '';
  const info = state.recoveryAdmin;
  const status = !info ? '' : `<ul class="alert-list">
      <li><b>Pregunta secreta:</b> ${info.tienePregunta ? esc(info.pregunta) : 'Sin configurar'}</li>
      <li><b>Código de recuperación:</b> ${info.tieneCodigo ? 'Configurado (solo tú lo conoces; genera uno nuevo si lo perdiste)' : 'Sin configurar'}</li>
    </ul>`;
  return `<section class="card recovery-card">
      <h2>Recuperación de contraseña</h2>
      <p class="muted">Si olvidas tu contraseña, en la pantalla de acceso toca “¿Olvidaste tu contraseña?” y usa tu pregunta secreta o tu código de recuperación.</p>
      ${status}
      ${state.recoveryMsg ? `<div class="ok-box">${esc(state.recoveryMsg)}</div>` : ''}
      <form data-action="recovery-question" autocomplete="off">
        <h3>${info?.tienePregunta ? 'Cambiar pregunta y respuesta secreta' : 'Configurar pregunta secreta'}</h3>
        ${questionFields('panel', info?.pregunta || '')}
        <button class="btn ghost block" type="submit">Guardar pregunta secreta</button>
      </form>
      <h3>Código de recuperación</h3>
      <p class="muted">Al generar uno nuevo, el código anterior deja de servir.</p>
      <button class="btn yellow block" type="button" data-action="regen-code">${info?.tieneCodigo ? 'Generar código de recuperación nuevo' : 'Generar código de recuperación'}</button>
    </section>`;
}

function fechaHora(iso) {
  const date = new Date(iso || '');
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('es-MX', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function bundledLabel(incluido) {
  if (!incluido) return 'Cargar catálogo incluido';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(incluido.version || '');
  const fecha = m ? `${Number(m[3])} ${['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][Number(m[2]) - 1]} ${m[1]}` : (incluido.version || '');
  return `Cargar catálogo incluido${fecha ? ` (${fecha}` : ''}${fecha ? ', ' : ' ('}${fmt(incluido.articulos)} artículos)`;
}


function uploadBanner() {
  const status = state.uploadStatus;
  if (state.uploading) return '<div class="upload-status loading" role="status">⏳ Subiendo y procesando base de datos…</div>';
  if (!status) return state.uploadMsg ? `<div class="ok-box">${esc(state.uploadMsg)}</div>` : '';
  if (status.ok) {
    return `<div class="upload-banner" role="status">✓ Base de datos cargada correctamente: ${esc(status.archivo)} · ${fmt(status.articulos)} artículos · ${esc(fechaHora(status.actualizado || status.version) || '')}</div>`;
  }
  return `<div class="upload-status" role="alert" style="background:#fde8e8;border:2px solid var(--red);color:var(--red)">✕ Error al subir la base de datos: ${esc(status.reason)} <button class="text-btn" type="button" data-action="upload-alert">Ver detalle</button></div>`;
}

function detectedText(hojas) {
  const hoja = (hojas || []).find((item) => item.detectadas && item.detectadas.codigo) || (hojas || [])[0];
  if (!hoja) return '';
  const labels = { codigo: 'código', descripcion: 'descripción', linea: 'línea', unidad: 'unidad', existencia: 'existencia', articulo: 'artículo', codigoCaja: 'código de caja', piezas: 'piezas' };
  return Object.entries(hoja.detectadas || {}).map(([key, value]) => `${labels[key] || key}: ${value}`).join(' · ');
}

function uploadAlertHtml() {
  const alert = state.uploadAlert;
  if (!alert) return '';
  if (alert.ok) {
    const hojas = alert.hojas || [];
    const hojaNames = hojas.map((h) => h.nombre).filter(Boolean);
    const detected = detectedText(hojas);
    const ignored = alert.columnasIgnoradas || [];
    return `<div class="modal" id="dlgUploadAlert"><div class="sheet alert-ok" role="alertdialog" aria-labelledby="uploadAlertTitle">
      <div class="alert-icon" aria-hidden="true">✅</div>
      <h2 id="uploadAlertTitle">✓ Base de datos cargada correctamente</h2>
      <ul class="alert-list">
        <li><b>Archivo:</b> ${esc(alert.archivo || '—')}</li>
        <li><b>Artículos cargados:</b> ${fmt(alert.articulos)}${alert.antes != null ? ` (antes había ${fmt(alert.antes)})` : ''}</li>
        <li><b>Presentaciones de caja:</b> ${fmt(alert.equivalencias)}${alert.equivalenciasConservadas ? ' (se conservaron las que ya estaban, porque el archivo no trae cajas)' : ''}</li>
        ${hojaNames.length ? `<li><b>Hoja usada:</b> ${esc(hojaNames.join(', '))}${hojas[0].filaEncabezado ? ` (encabezados en la fila ${hojas[0].filaEncabezado})` : ''}</li>` : ''}
        ${detected ? `<li><b>Columnas detectadas:</b> ${esc(detected)}</li>` : ''}
        ${ignored.length ? `<li><b>Columnas de costo/precio ignoradas:</b> ${esc(ignored.join(', '))} (nadie las ve al contar)</li>` : ''}
        <li><b>Fecha de actualización:</b> ${esc(fechaHora(alert.actualizado || alert.version) || '—')}</li>
      </ul>
      <p class="muted">Las capturas que ya existían se conservan.</p>
      <button class="btn primary block" type="button" data-action="upload-alert-close">Aceptar</button>
    </div></div>`;
  }
  return `<div class="modal" id="dlgUploadAlert"><div class="sheet alert-bad" role="alertdialog" aria-labelledby="uploadAlertTitle">
    <div class="alert-icon" aria-hidden="true">⛔</div>
    <h2 id="uploadAlertTitle">✕ Error al subir la base de datos</h2>
    ${alert.archivo ? `<p><b>Archivo:</b> ${esc(alert.archivo)}</p>` : ''}
    <p>${esc(alert.reason)}</p>
    <p class="alert-kept">La base de datos anterior se conservó intacta.</p>
    <button class="btn primary block" type="button" data-action="upload-alert-close">Aceptar</button>
  </div></div>`;
}

function catalogCard() {
  const cat = state.catalogo || {};
  const origen = cat.origen === 'manual' ? 'subido por el administrador' : 'incluido en la app';
  return `<section class="card catalog-card">
      <h2>Subir base (catálogo)</h2>
      <p class="lead">Catálogo actual: <b>${fmt(cat.articulos)} artículos</b> · ${fmt(cat.equivalencias)} presentaciones de caja</p>
      <p class="muted">Actualizado: ${esc(fechaHora(cat.version) || '—')} · Origen: ${esc(origen)}</p>
      ${uploadBanner()}
      <form data-action="upload">
        <label>Archivo de la base (Excel, CSV o JSON)<input name="file" type="file" accept=".xlsx,.csv,.json,application/json" required ${state.uploading ? 'disabled' : ''}></label>
        <button class="btn primary block big" type="submit" ${state.uploading ? 'disabled' : ''}>${state.uploading ? 'Subiendo y procesando base de datos…' : 'Subir base (catálogo)'}</button>
      </form>
      <p class="muted">Reemplaza el catálogo. Las capturas que ya existan se conservan. Las columnas de costo o precio se ignoran.</p>
      <button class="btn yellow block" type="button" data-action="load-bundled" ${state.uploading ? 'disabled' : ''}>${state.uploading ? 'Subiendo y procesando base de datos…' : esc(bundledLabel(cat.incluido))}</button>
    </section>`;
}

function homeView() {
  const cards = state.sessions.length ? state.sessions.map((session) => {
    const pct = session.articlesTotal ? Math.round(session.articlesCounted / session.articlesTotal * 1000) / 10 : 0;
    return `<button class="card" data-action="open" data-id="${esc(session.id)}" type="button" style="width:100%;text-align:left">
      <h2>${esc(session.name)}</h2>
      <div class="pill">${esc(fechaLarga(session.date))}</div>
      <div class="meta">${session.status === 'closed' ? 'Cerrado' : 'Abierto'} · ${session.participants} participantes · ${fmt(session.activeLines)} capturas</div>
      <div class="progress" style="margin-top:8px"><div style="width:${pct}%"></div></div>
      <div class="meta">${fmt(session.articlesCounted)} de ${fmt(session.articlesTotal)} artículos (${pct}%)</div>
    </button>`;
  }).join('') : `<div class="empty"><img src="/brand/massito.png" alt="Massito"><p class="lead">Todavía no hay inventarios.</p></div>`;
  const today = new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  return `${header('<button class="text-btn" data-action="logout" type="button">Salir</button>')}
    <main>
      <h1>Inventarios</h1>
      ${state.error ? `<div class="error">${esc(state.error)}</div>` : ''}
      ${catalogCard()}
      <form class="card" data-action="create-session">
        <h2>Nuevo inventario</h2>
        <label>Nombre<input name="name" required maxlength="120" placeholder="Ej. Conteo de diciembre"></label>
        <label>Fecha<input name="date" type="date" required value="${iso}"></label>
        <button class="btn primary block" type="submit">Crear inventario</button>
      </form>
      ${cards}
      ${passwordCard()}
      ${recoveryCard()}
    </main>`;
}

function tabs() {
  const items = [
    ['resumen', 'Resumen'],
    ['participantes', 'Participantes'],
    ['consolidado', 'Consolidado'],
    ['repetidos', 'Repetidos'],
    ['sincountar', 'Sin contar'],
    ['nosistema', 'Para dar de alta'],
    ['capturas', 'Capturas'],
    ['historial', 'Historial'],
    ['catalogo', 'Catálogo'],
  ];
  return `<div class="tabs">${items.map(([id, label]) =>
    `<button type="button" data-action="tab" data-tab="${id}" class="${state.tab === id ? 'active' : ''}">${label}</button>`).join('')}</div>`;
}

function sessionHead() {
  const session = state.resumen?.session;
  const closed = session?.status === 'closed';
  return `${header(`<button class="text-btn" data-action="home" type="button">Inicio</button>`)}
    <main>
      <h1>${esc(session?.name || 'Inventario')}</h1>
      <div class="pill">${esc(fechaLarga(session?.date || ''))}</div>
      <div class="live">${closed ? 'Cerrado' : 'En vivo'} · ${hora(state.resumen?.updatedAt) || ''}</div>
      ${closed ? '<p class="muted">Puedes corregir capturas. El cambio queda en el historial.</p>' : ''}
      <div class="actions">
        ${closed
          ? '<button class="btn ghost" data-action="reopen" type="button">Reabrir</button>'
          : '<button class="btn danger" data-action="close-session" type="button">Cerrar inventario</button>'}
        <a class="btn yellow" href="/api/admin/sesiones/${esc(state.sessionId)}/export.xlsx">Exportar Excel</a>
        <button class="btn danger" data-action="ask-reset" type="button">Reiniciar inventario</button>
        <button class="btn ghost" data-action="refresh" type="button">Actualizar</button>
      </div>
      ${state.error ? `<div class="error">${esc(state.error)}</div>` : ''}
      ${tabs()}`;
}

function resumenTab() {
  const p = state.resumen?.progress || {};
  const people = state.resumen?.participants || [];
  const recent = state.resumen?.recent || [];
  return `<div class="kpis">
      <div class="kpi"><b>${fmt(p.articlesCounted)}</b><span>de ${fmt(p.articlesTotal)} artículos</span></div>
      <div class="kpi"><b>${fmt(p.percent)}%</b><span>avance del catálogo</span></div>
      <div class="kpi"><b>${fmt(p.activeLines)}</b><span>capturas activas</span></div>
      <div class="kpi"><b>${fmt(p.conflicts)}</b><span>repetidos por revisar</span></div>
      <button class="kpi kpi-btn" type="button" data-action="tab" data-tab="nosistema"><b>${fmt(p.unknownLines)}</b><span>capturas “Para dar de alta”</span></button>
    </div>
    <div class="progress"><div style="width:${p.percent || 0}%"></div></div>
    <h2 style="margin-top:16px">Quién cuenta</h2>
    ${people.length ? people.map((person) => `<div class="item person-row">
      <div class="grow"><div class="desc">${esc(person.name || 'Sin entrar')}</div>
      <div class="meta">${person.status === 'revoked' ? 'Enlace anulado' : person.status === 'invited' ? 'Todavía no entra' : 'Activo'} · ${fmt(person.activeLines)} capturas · visto ${hora(person.lastSeenAt) || '—'}</div></div>
      <div class="badge">${fmt(person.qty)}</div>
      ${deleteCountButton(person)}</div>`).join('') : '<p class="muted">Crea enlaces en Participantes.</p>'}
    <h2>Últimas capturas</h2>
    ${recent.length ? recent.map((line) => `<div class="item"><div class="grow"><div class="desc">${esc(line.description)}</div>
      <div class="meta">${esc(line.participantName)} · ${esc(line.zone)} · ${hora(line.capturedAt)}</div></div>
      <div class="badge">${fmt(line.qty)}</div></div>`).join('') : `<div class="empty"><img src="/brand/massito.png" alt="Massito"><p>Aún no hay conteos.</p></div>`}`;
}

function personCaptureCount(person) {
  const total = person.totalLines ?? person.activeLines ?? 0;
  return Number(total) || 0;
}

function deleteCountButton(person) {
  const n = personCaptureCount(person);
  if (!n) return '<button class="btn ghost small delete-count" type="button" disabled title="Sin capturas">Sin capturas</button>';
  return `<button class="btn danger small delete-count" type="button" data-action="ask-delete-count" data-id="${esc(person.id)}" data-name="${esc(person.name || 'Sin nombre')}" data-zones="${esc((person.zones || []).join(', '))}" data-count="${n}">Eliminar conteo</button>`;
}

function participantesTab() {
  const cards = state.participants.map((person) => `<article class="card">
    <h2>${esc(person.name || 'Enlace sin usar')}</h2>
    <div class="meta">${person.status === 'revoked' ? 'Enlace anulado' : person.status === 'invited' ? 'Sin entrar' : 'Activo'}
      · ${fmt(person.activeLines || 0)} capturas · ${fmt(person.qty || 0)} en total</div>
    ${(person.zones || []).map((zone) => `<span class="tag">${esc(zone)}</span>`).join('') || '<div class="meta">Sin zona asignada</div>'}
    ${person.status === 'revoked' ? '' : `<img class="qr" alt="Código QR para unirse" src="${person.qrDataUrl || ''}">
      <input class="field linkbox" readonly value="${esc(person.joinUrl || '')}">
      <button class="btn yellow block" type="button" data-action="copy" data-url="${esc(person.joinUrl || '')}">Copiar enlace</button>`}
    <div class="row person-actions">
      ${deleteCountButton(person)}
      ${person.status === 'revoked'
        ? `<button class="btn ghost" type="button" data-action="restore-person" data-id="${esc(person.id)}">Reactivar enlace</button>`
        : `<button class="btn danger" type="button" data-action="revoke-person" data-id="${esc(person.id)}">Anular enlace</button>`}
    </div>
    <form data-action="zones" data-id="${esc(person.id)}" style="margin-top:8px">
      <label>Zonas asignadas<input name="zones" value="${esc((person.zones || []).join(', '))}" placeholder="Pasillo 1, Rack B, Bodega"></label>
      <button class="btn ghost block" type="submit">Guardar zonas</button>
    </form>
  </article>`).join('');
  return `<form class="card" data-action="create-person">
      <h2>Nuevo participante</h2>
      <p class="muted">La persona escribe su nombre al abrir el enlace. Asígnale pasillo, rack o bodega si ya lo sabes.</p>
      <label>Nombre (opcional)<input name="name" maxlength="80" placeholder="Ej. Luis"></label>
      <label>Zonas<input name="zones" placeholder="Pasillo 2, Rack A"></label>
      <button class="btn primary block" type="submit">Crear enlace</button>
    </form>
    ${cards || `<div class="empty"><img src="/brand/massito.png" alt="Massito"><p>Crea el primer enlace.</p></div>`}`;
}

function consolidadoTab() {
  const rows = state.consolidado || [];
  return `<input id="q" class="field" placeholder="Buscar en el consolidado" value="${esc(state.q)}">
    <p class="muted">${rows.length} artículos con conteo</p>
    ${rows.length ? rows.map((row) => `<div class="item">
      <div class="grow"><div class="desc">${esc(row.description)}</div>
        <div class="meta">${esc(row.noCode ? '(sin código)' : row.code)} · ${esc(row.unit || 'PZ')} · ${esc(row.zones.join(', '))} · ${esc(row.participants.map((p) => p.name).join(', '))}</div>
        ${row.notes?.length ? `<div class="meta">Nota: ${esc(row.notes.join(' | '))}</div>` : ''}
        ${row.systemQty == null ? '' : `<div class="meta">En sistema: ${fmt(row.systemQty)} · Diferencia: ${fmt(row.difference)}</div>`}
        ${row.conflict ? `<div class="badge bad">Repetido en ${esc(row.conflictZones.join(', '))}</div>` : ''}
      </div>
      <div class="badge ${row.conflict ? 'bad' : ''}">${fmt(row.qty)}</div>
    </div>`).join('') : `<div class="empty"><img src="/brand/massito.png" alt="Massito"><p>Todavía no hay conteo.</p></div>`}`;
}

function repetidosTab() {
  if (!state.repetidos.length) {
    return `<div class="empty"><img src="/brand/massito.png" alt="Massito"><p class="lead">No hay repetidos.</p><p class="muted">Aparecen cuando dos personas cuentan el mismo producto en la misma zona.</p></div>`;
  }
  return state.repetidos.map((item) => `<article class="card">
    <h2>${esc(item.description)}</h2>
    <div class="pill">${esc(item.zone)}</div>
    <div class="meta">${esc(item.code)}</div>
    ${item.participants.map((person) => `<div class="item">
      <div class="grow"><div class="desc">${esc(person.name)}</div><div class="meta">${person.lines.length === 1 ? '1 captura' : `${person.lines.length} capturas`}</div></div>
      <div class="badge bad">${fmt(person.qty)}</div>
      ${person.lines.map((line) => `<button class="btn danger small" type="button" data-action="ask-void" data-id="${esc(line.id)}">Anular ${fmt(line.qty)}</button>`).join('')}
    </div>`).join('')}
  </article>`).join('');
}

function sinContarTab() {
  const lineas = state.catalogo?.lineas || [];
  return `<input id="q" class="field" placeholder="Buscar pendiente" value="${esc(state.q)}">
    <label>Línea<select id="linea"><option value="">Todas</option>${lineas.map((line) => `<option ${state.linea === line ? 'selected' : ''}>${esc(line)}</option>`).join('')}</select></label>
    <p class="muted">${fmt(state.sinContar.total)} sin contar${state.sinContar.rows.length < state.sinContar.total ? ` · mostrando ${state.sinContar.rows.length}` : ''}</p>
    ${state.sinContar.rows.map((article) => `<div class="item"><div class="grow"><div class="desc">${esc(article.description)}</div>
      <div class="meta">${esc(article.code)} · ${esc(article.line)} · ${esc(article.unit || '')}</div></div>
      <div class="badge">0</div></div>`).join('')}`;
}

function capturasTab() {
  return `<input id="q" class="field" placeholder="Buscar captura" value="${esc(state.q)}">
    ${state.capturas.length ? state.capturas.slice().reverse().map((line) => `<div class="item" style="${line.status === 'void' ? 'opacity:.65' : ''}">
      <div class="grow"><div class="desc">${esc(line.description)}</div>
        <div class="meta">${esc(line.participantName)} · ${esc(line.zone)} · ${esc(line.inputMode)}${line.inputMode === 'cajas' ? ` (${fmt(line.qtyBoxes)} × ${fmt(line.piecesPerBox)})` : ''} · ${hora(line.capturedAt)}
          ${line.unknown ? ' · <span class="badge nosys">Para dar de alta</span>' : ''}${line.note ? ` · Nota: ${esc(line.note)}` : ''}
          ${line.status === 'void' ? ` · ANULADA ${esc(line.voidReason)}` : ''}</div></div>
      <div class="badge ${line.status === 'void' ? 'bad' : ''}">${fmt(line.qty)}</div>
      ${line.status === 'void'
        ? `<button class="btn ghost small" type="button" data-action="ask-restore" data-id="${esc(line.id)}">Reactivar</button>`
        : `<button class="btn ghost small" type="button" data-action="ask-edit" data-id="${esc(line.id)}" data-qty="${line.qty}" data-zone="${esc(line.zone)}">Editar</button>
           <button class="btn danger small" type="button" data-action="ask-void" data-id="${esc(line.id)}">Anular</button>`}
    </div>`).join('') : `<div class="empty"><img src="/brand/massito.png" alt="Massito"><p>No hay capturas.</p></div>`}`;
}

function noSistemaTab() {
  const data = state.noSistema || { resumen: [], capturas: [], total: 0, articulos: 0, piezas: 0 };
  const code = (row) => (row.noCode || String(row.articleCode || '').startsWith('SC-') ? '(sin código)' : (row.displayCode ?? row.code));
  const resumen = data.resumen.length ? data.resumen.map((row) => `<div class="item">
      <div class="grow"><div class="desc">${esc(row.description)} <span class="badge nosys">Para dar de alta</span></div>
        <div class="meta">Código de barras: ${esc(code(row))} · Departamento: <b>${esc((row.departments || []).join(' | ') || 'SIN CLASIFICAR')}</b> · Costo unitario: <b>${esc(money(row.costs?.[0]))}</b>${row.costs?.length > 1 ? ` (otros: ${esc(row.costs.slice(1).map(money).join(', '))})` : ''}</div>
        <div class="meta">Zonas: ${esc(row.zones.join(', '))} · ${esc(row.participants.map((p) => p.name).join(', '))} · ${row.captures} captura${row.captures === 1 ? '' : 's'}${row.boxes ? ` · ${fmt(row.boxes)} cajas` : ''}</div>
        ${row.descriptions?.length > 1 ? `<div class="meta">También descrito como: ${esc(row.descriptions.filter((d) => d !== row.description).join(' | '))}</div>` : ''}
        ${row.notes?.length ? `<div class="meta">Notas: ${esc(row.notes.join(' | '))}</div>` : ''}
        ${row.conflict ? '<div class="badge bad">Repetido en la misma zona</div>' : ''}
      </div>
      <div class="badge">${fmt(row.qty)}</div>
    </div>`).join('') : `<div class="empty"><img src="/brand/massito.png" alt="Massito"><p>Nadie ha registrado artículos fuera del sistema.</p></div>`;
  const detalle = data.capturas.map((line) => `<div class="item" style="${line.status === 'void' ? 'opacity:.65' : ''}">
      <div class="grow"><div class="desc">${esc(line.description)}</div>
        <div class="meta">Código de barras: ${esc(code(line))} · Depto.: ${esc(line.department || 'SIN CLASIFICAR')} · Costo: ${esc(money(line.unitCost))} · ${esc(line.participantName)} · ${esc(line.zone)} · ${line.inputMode === 'cajas' ? `${fmt(line.qtyBoxes)} cajas × ${fmt(line.piecesPerBox)}` : esc(line.inputMode)} · ${hora(line.capturedAt)}
          ${line.note ? ` · Nota: ${esc(line.note)}` : ''}${line.status === 'void' ? ` · ANULADA ${esc(line.voidReason)}` : ''}</div></div>
      <div class="badge ${line.status === 'void' ? 'bad' : ''}">${fmt(line.qty)}</div>
      ${line.status === 'void'
        ? `<button class="btn ghost small" type="button" data-action="ask-restore" data-id="${esc(line.id)}">Reactivar</button>`
        : `<button class="btn danger small" type="button" data-action="ask-void" data-id="${esc(line.id)}">Anular</button>`}
    </div>`).join('');
  return `<div class="kpis">
      <div class="kpi"><b>${fmt(data.articulos)}</b><span>artículos para dar de alta</span></div>
      <div class="kpi"><b>${fmt(data.total)}</b><span>capturas activas</span></div>
      <div class="kpi"><b>${fmt(data.piezas)}</b><span>piezas en total</span></div>
    </div>
    <p><a class="btn yellow block" href="/api/admin/sesiones/${esc(state.sessionId)}/altas.xlsx">Descargar altas (Excel)</a></p>
    <p class="muted">Productos que los participantes registraron porque no aparecen en el sistema. Están aparte del consolidado del catálogo: mándalos a dar de alta en MyBusiness. También salen en el Excel del inventario, hojas “Para dar de alta” y “Detalle altas”.</p>
    <h2>Resumen por artículo</h2>
    ${resumen}
    ${data.capturas.length ? `<h2>Capturas</h2>${detalle}` : ''}`;
}

function historialTab() {
  if (!state.historial.length) return `<div class="empty"><img src="/brand/massito.png" alt="Massito"><p>El historial está vacío.</p></div>`;
  return state.historial.map((event) => {
    const labels = { 'inventario.reiniciar': 'Inventario reiniciado', 'participante.conteo_eliminar': 'Conteo de participante eliminado' };
    const label = labels[event.action] || event.action;
    const extra = event.action === 'inventario.reiniciar' && event.detail?.capturasBorradas !== undefined
      ? ` · ${fmt(event.detail.capturasBorradas)} capturas borradas` : '';
    const extraPerson = event.action === 'participante.conteo_eliminar'
      ? ` · ${esc(event.detail?.participante || 'Sin nombre')} · ${fmt(event.detail?.capturasEliminadas)} capturas eliminadas` : '';
    return `<div class="item"><div class="grow"><div class="desc">${esc(label)}</div>
    <div class="meta">${esc(event.actorName || '')} · ${hora(event.createdAt)}${extra}${extraPerson}${event.detail?.reason ? ` · ${esc(event.detail.reason)}` : ''}</div></div></div>`;
  }).join('');
}

function catalogoTab() {
  const cat = state.catalogo || {};
  return `<div class="card">
    <h2>Catálogo</h2>
    <p class="lead">${fmt(cat.articulos)} artículos · ${fmt(cat.equivalencias)} presentaciones de caja</p>
    <p class="muted">Sube Excel, CSV o JSON. El archivo reemplaza el catálogo. Las columnas de costo o precio se ignoran y no se muestran.</p>
    ${uploadBanner()}
    <form data-action="upload">
      <label>Archivo<input name="file" type="file" accept=".xlsx,.csv,.json,application/json" required ${state.uploading ? 'disabled' : ''}></label>
      <button class="btn primary block" type="submit" ${state.uploading ? 'disabled' : ''}>${state.uploading ? 'Subiendo y procesando base de datos…' : 'Cargar catálogo'}</button>
    </form>
  </div>`;
}

function modal() {
  if (!state.modal) return '';
  const modal = state.modal;
  if (modal.type === 'delete-count') {
    const n = Number(modal.count) || 0;
    return `<div class="modal" id="dlgDeleteCount"><div class="sheet" role="alertdialog" aria-modal="true" aria-labelledby="deleteCountTitle">
      <h2 id="deleteCountTitle">¿Estás seguro de que deseas eliminar la partida?</h2>
      <p class="delete-count-detail">Se eliminarán <b>${fmt(n)} captura${n === 1 ? '' : 's'}</b> de <b>${esc(modal.name)}</b>${modal.zones ? ` (zona: ${esc(modal.zones)})` : ''}. Los conteos de los demás participantes no se tocan y su enlace seguirá funcionando.</p>
      <p class="muted">Incluye sus artículos del catálogo y los de “Para dar de alta”. Quedará registrado en el historial.</p>
      ${state.error ? `<div class="error">${esc(state.error)}</div>` : ''}
      <div class="row modal-actions">
        <button class="btn ghost" type="button" data-action="modal-close">Cancelar</button>
        <button class="btn danger" type="button" data-action="confirm-delete-count" ${state.deletingCount ? 'disabled' : ''}>${state.deletingCount ? 'Eliminando…' : 'Sí, eliminar'}</button>
      </div>
    </div></div>`;
  }
  if (modal.type === 'reset') {
    const ok = state.resetText.trim().toUpperCase() === 'REINICIAR';
    return `<div class="modal"><form class="sheet" data-action="confirm-reset">
      <h2>Reiniciar inventario</h2>
      <p>Se borrarán <b>todas las capturas</b> de “${esc(state.resumen?.session?.name || 'este inventario')}” (${fmt(state.resumen?.progress?.activeLines)} capturas activas).</p>
      <p>El inventario, los enlaces de los participantes y sus zonas <b>se conservan</b>: los enlaces siguen funcionando y cada teléfono quitará de su cola las capturas anteriores al reinicio.</p>
      <p class="muted">Antes de reiniciar puedes descargar un respaldo en Excel.</p>
      <a class="btn yellow block" href="/api/admin/sesiones/${esc(state.sessionId)}/export.xlsx">Descargar respaldo (Excel)</a>
      <label>Escribe <b>REINICIAR</b> para confirmar
        <input id="resetConfirm" name="confirmacion" autocomplete="off" autocapitalize="characters" value="${esc(state.resetText)}">
      </label>
      ${state.error ? `<div class="error">${esc(state.error)}</div>` : ''}
      <button id="resetGo" class="btn danger block" type="submit" ${ok ? '' : 'disabled'}>Reiniciar inventario</button>
      <button class="btn ghost block" type="button" data-action="modal-close">Cancelar</button>
    </form></div>`;
  }
  if (modal.type === 'edit') {
    return `<div class="modal"><form class="sheet" data-action="save-edit">
      <h2>Corregir captura</h2>
      <label>Cantidad<input name="qty" inputmode="decimal" value="${esc(modal.qty)}" required></label>
      <label>Zona<input name="zone" value="${esc(modal.zone)}" required></label>
      <label>Motivo<input name="reason" required minlength="3" placeholder="Ej. se contó de más"></label>
      <button class="btn primary block" type="submit">Guardar cambio</button>
      <button class="btn ghost block" type="button" data-action="modal-close">Cancelar</button>
    </form></div>`;
  }
  return `<div class="modal"><form class="sheet" data-action="save-reason">
    <h2>${esc(modal.title)}</h2>
    <label>Motivo<input name="reason" required minlength="3" placeholder="Escribe por qué"></label>
    <button class="btn primary block" type="submit">Confirmar</button>
    <button class="btn ghost block" type="button" data-action="modal-close">Cancelar</button>
  </form></div>`;
}

function paint() {
  const y = document.scrollingElement.scrollTop;
  let html = '';
  if (state.recoveryReveal) html = recoveryRevealView();
  else if (!state.me) html = state.needsSetup ? setupView() : (state.view === 'reset' ? resetView() : loginView());
  else if (state.view === 'home') html = homeView();
  else {
    const body = {
      resumen: resumenTab,
      participantes: participantesTab,
      consolidado: consolidadoTab,
      repetidos: repetidosTab,
      sincountar: sinContarTab,
      nosistema: noSistemaTab,
      capturas: capturasTab,
      historial: historialTab,
      catalogo: catalogoTab,
    }[state.tab] || resumenTab;
    html = `${sessionHead()}${body()}</main>${modal()}`;
  }
  // Si el acceso ya está en pantalla (viene en admin.html), no se vuelve a dibujar:
  // así no se borra lo que el navegador llenó ni lo que se escribió mientras cargaba.
  const keepLogin = !state.me && !state.needsSetup && !state.recoveryReveal && state.view !== 'reset'
    && !state.error && app.querySelector('[data-action="login"]');
  if (!keepLogin) app.innerHTML = html + uploadAlertHtml();
  document.scrollingElement.scrollTop = y;
  if (state.refocus) {
    const el = $(state.refocus);
    if (el) {
      el.focus();
      const end = el.value?.length || 0;
      el.setSelectionRange?.(end, end);
    }
    state.refocus = '';
  }
}

async function loadSessions() {
  const data = await api('/api/admin/sesiones');
  state.sessions = data.sesiones;
}

async function loadResumen() {
  state.resumen = await api(`/api/admin/sesiones/${state.sessionId}/resumen`);
}

async function loadTab() {
  const id = state.sessionId;
  if (state.tab === 'participantes') {
    state.participants = (await api(`/api/admin/sesiones/${id}/participantes`)).participantes;
  } else if (state.tab === 'consolidado') {
    state.consolidado = (await api(`/api/admin/sesiones/${id}/consolidado?q=${encodeURIComponent(state.q)}`)).rows;
  } else if (state.tab === 'repetidos') {
    state.repetidos = (await api(`/api/admin/sesiones/${id}/repetidos`)).repetidos;
  } else if (state.tab === 'sincountar') {
    if (!state.catalogo) state.catalogo = await api('/api/admin/catalogo');
    state.sinContar = await api(`/api/admin/sesiones/${id}/sin-contar?q=${encodeURIComponent(state.q)}&linea=${encodeURIComponent(state.linea)}`);
  } else if (state.tab === 'nosistema') {
    state.noSistema = await api(`/api/admin/sesiones/${id}/no-sistema`);
  } else if (state.tab === 'capturas') {
    state.capturas = (await api(`/api/admin/sesiones/${id}/capturas?q=${encodeURIComponent(state.q)}`)).capturas;
  } else if (state.tab === 'historial') {
    state.historial = (await api(`/api/admin/sesiones/${id}/historial`)).historial;
  } else if (state.tab === 'catalogo') {
    state.catalogo = await api('/api/admin/catalogo');
  }
}

async function refresh(full = true) {
  state.error = '';
  try {
    if (state.view === 'home') {
      await loadSessions();
      await loadRecoveryAdmin();
      try { state.catalogo = await api('/api/admin/catalogo'); } catch { /* se muestra sin datos */ }
    }
    if (state.view === 'session') {
      await loadResumen();
      if (full) await loadTab();
    }
  } catch (error) {
    state.error = error.message;
  }
  paint();
}

app.addEventListener('submit', async (event) => {
  const form = event.target.closest('form');
  if (!form) return;
  event.preventDefault();
  const action = form.dataset.action;
  const data = Object.fromEntries(new FormData(form).entries());
  try {
    state.error = '';
    if (action === 'setup') {
      if (edgeSpaces(data.password)) throw new Error('La contraseña no puede empezar ni terminar con espacios. Quítalos y vuelve a escribirla.');
      if (data.password !== data.confirm) throw new Error('Las contraseñas no coinciden.');
      const pregunta = questionFromForm(data);
      if (pregunta.trim().length < 5) throw new Error('Elige o escribe una pregunta secreta de recuperación.');
      if (String(data.respuesta || '').trim().length < 3) throw new Error('La respuesta secreta debe tener al menos 3 caracteres.');
      const result = await api('/api/admin/configurar', {
        method: 'POST',
        body: { password: data.password, confirm: data.confirm, pregunta, respuesta: data.respuesta },
      });
      rememberPassword(data.password);
      state.needsSetup = false;
      state.canChangePassword = true;
      state.me = true;
      state.view = 'home';
      if (result.recuperacion?.codigo) {
        state.recoveryReveal = { codigo: result.recuperacion.codigo, pregunta: result.recuperacion.pregunta, titulo: 'Contraseña creada · tu código de recuperación' };
        state.afterReveal = 'home';
        paint();
        return;
      }
      await refresh();
      return;
    }
    if (action === 'change-password') {
      if (edgeSpaces(data.password)) throw new Error('La contraseña no puede empezar ni terminar con espacios. Quítalos y vuelve a escribirla.');
      if (data.password !== data.confirm) throw new Error('Las contraseñas no coinciden.');
      await api('/api/admin/contrasena', {
        method: 'POST',
        body: { current: data.current, password: data.password, confirm: data.confirm },
      });
      rememberPassword(data.password);
      form.reset();
      toast('Contraseña cambiada');
      paint();
      return;
    }
    if (action === 'login') {
      await api('/api/admin/login', { method: 'POST', body: { password: data.password } });
      rememberPassword(data.password);
      state.me = true;
      state.view = 'home';
      await refresh();
      return;
    }
    if (action === 'reset-password') {
      if (edgeSpaces(data.password)) throw new Error('La contraseña no puede empezar ni terminar con espacios. Quítalos y vuelve a escribirla.');
      if (data.password !== data.confirm) throw new Error('Las contraseñas no coinciden.');
      const result = await api('/api/admin/restablecer', {
        method: 'POST',
        body: { metodo: data.metodo, respuesta: data.respuesta, codigo: data.codigo, password: data.password, confirm: data.confirm },
      });
      rememberPassword(data.password);
      state.needsSetup = false;
      state.canChangePassword = true;
      state.me = true;
      state.view = 'home';
      state.recovery = null;
      if (result.codigoNuevo) {
        state.recoveryReveal = { codigo: result.codigoNuevo, titulo: 'Contraseña restablecida · tu nuevo código de recuperación' };
        state.afterReveal = 'home';
        paint();
        return;
      }
      toast('Contraseña restablecida');
      await refresh();
      return;
    }
    if (action === 'recovery-question') {
      const pregunta = questionFromForm(data);
      if (pregunta.trim().length < 5) throw new Error('Elige o escribe una pregunta secreta.');
      await api('/api/admin/recuperacion/pregunta', { method: 'POST', body: { pregunta, respuesta: data.respuesta } });
      state.recoveryMsg = 'Pregunta y respuesta secreta guardadas.';
      await loadRecoveryAdmin();
      paint();
      return;
    }
    if (action === 'create-session') {
      const session = await api('/api/admin/sesiones', { method: 'POST', body: data });
      state.sessionId = session.id;
      state.view = 'session';
      state.tab = 'participantes';
      await refresh();
      return;
    }
    if (action === 'create-person') {
      await api(`/api/admin/sesiones/${state.sessionId}/participantes`, { method: 'POST', body: data });
      toast('Enlace creado');
      await refresh();
      return;
    }
    if (action === 'zones') {
      await api(`/api/admin/participantes/${form.dataset.id}`, { method: 'PATCH', body: { zones: data.zones } });
      toast('Zonas guardadas');
      await refresh();
      return;
    }
    if (action === 'upload') {
      const input = form.querySelector('input[type=file]');
      const file = input?.files?.[0];
      if (!file) {
        showUploadError('', 'Elige un archivo de la base (Excel, CSV o JSON).');
        return;
      }
      if (state.uploading) return;
      const formData = new FormData();
      formData.append('file', file, file.name);
      await runUpload(file.name, () => uploadApi('/api/admin/catalogo', { method: 'POST', body: formData }));
      return;
    }
    if (action === 'confirm-reset') {
      if (data.confirmacion.trim().toUpperCase() !== 'REINICIAR') throw new Error('Escribe REINICIAR para confirmar.');
      const result = await api(`/api/admin/sesiones/${state.sessionId}/reiniciar`, {
        method: 'POST',
        body: { confirmacion: data.confirmacion },
      });
      state.modal = null;
      state.resetText = '';
      await refresh();
      toast(`Inventario reiniciado: ${fmt(result.capturasBorradas)} capturas borradas`);
      return;
    }
    if (action === 'save-edit') {
      await api(`/api/admin/capturas/${state.modal.id}`, { method: 'PATCH', body: data });
      state.modal = null;
      toast('Captura corregida');
      await refresh();
      return;
    }
    if (action === 'save-reason') {
      const modal = state.modal;
      await api(`/api/admin/capturas/${modal.id}/${modal.op}`, { method: 'POST', body: { reason: data.reason } });
      state.modal = null;
      toast('Listo');
      await refresh();
    }
  } catch (error) {
    state.error = error.message;
    if (action === 'login') state.me = false;
    paint();
  }
});

app.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button || button.closest('form') && button.type === 'submit') return;
  const action = button.dataset.action;
  try {
    if (action === 'toggle-password') {
      const input = document.getElementById(button.dataset.target);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.setAttribute('aria-pressed', show ? 'true' : 'false');
      button.innerHTML = `<span aria-hidden="true">${show ? '🙈' : '👁'}</span> ${show ? 'Ocultar' : 'Mostrar'}`;
      return;
    }
    if (action === 'forgot') {
      state.error = '';
      state.view = 'reset';
      state.recovery = null;
      paint();
      try {
        const res = await fetch('/api/admin/recuperacion/estado', { credentials: 'same-origin', cache: 'no-store' });
        state.recovery = await res.json();
      } catch {
        state.recovery = { disponible: false, motivo: 'No hay conexión con el servidor. Revisa tu internet.' };
      }
      paint();
      return;
    }
    if (action === 'reset-method') {
      if (state.recovery) state.recovery.metodo = button.dataset.method;
      state.error = '';
      paint();
      return;
    }
    if (action === 'back-login') {
      state.error = '';
      state.view = 'login';
      state.recovery = null;
      paint();
      return;
    }
    if (action === 'copy-code') {
      const code = state.recoveryReveal?.codigo || '';
      try { await navigator.clipboard.writeText(code); toast('Código copiado'); }
      catch {
        const range = document.createRange();
        const el = $('#recoveryCode');
        if (el) { range.selectNodeContents(el); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); }
        toast('Selecciona el código y cópialo');
      }
      return;
    }
    if (action === 'download-code') {
      downloadRecoveryBackup();
      return;
    }
    if (action === 'reveal-done') {
      const next = state.afterReveal;
      state.recoveryReveal = null;
      state.afterReveal = null;
      if (next === 'home-stay') { paint(); return; }
      state.view = 'home';
      await refresh();
      return;
    }
    if (action === 'regen-code') {
      if (state.recoveryAdmin?.tieneCodigo && !confirm('¿Generar un código de recuperación nuevo? El código anterior dejará de servir.')) return;
      const result = await api('/api/admin/recuperacion/codigo', { method: 'POST', body: {} });
      state.recoveryMsg = '';
      state.recoveryReveal = { codigo: result.codigo, pregunta: state.recoveryAdmin?.pregunta, titulo: 'Tu nuevo código de recuperación' };
      state.afterReveal = 'home-stay';
      await loadRecoveryAdmin();
      paint();
      window.scrollTo(0, 0);
      return;
    }
    if (action === 'logout') {
      await api('/api/admin/logout', { method: 'POST', body: {} });
      state.me = false;
      state.view = 'login';
      paint();
      return;
    }
    if (action === 'open') {
      state.sessionId = button.dataset.id;
      state.view = 'session';
      state.tab = 'resumen';
      state.q = '';
      await refresh();
      return;
    }
    if (action === 'home') {
      state.view = 'home';
      state.sessionId = null;
      await refresh();
      return;
    }
    if (action === 'tab') {
      state.tab = button.dataset.tab;
      state.q = '';
      state.linea = '';
      await refresh();
      return;
    }
    if (action === 'refresh') return refresh();
    if (action === 'close-session') {
      if (!confirm('¿Cerrar el inventario? Los participantes ya no podrán capturar.')) return;
      await api(`/api/admin/sesiones/${state.sessionId}/cerrar`, { method: 'POST', body: {} });
      await refresh();
      return;
    }
    if (action === 'reopen') {
      await api(`/api/admin/sesiones/${state.sessionId}/reabrir`, { method: 'POST', body: {} });
      await refresh();
      return;
    }
    if (action === 'copy') {
      try { await navigator.clipboard.writeText(button.dataset.url); toast('Enlace copiado'); }
      catch { toast('Selecciona el enlace y cópialo'); }
      return;
    }
    if (action === 'revoke-person') {
      if (!confirm('¿Anular este enlace? Esa persona ya no podrá contar.')) return;
      await api(`/api/admin/participantes/${button.dataset.id}/anular`, { method: 'POST', body: {} });
      await refresh();
      return;
    }
    if (action === 'restore-person') {
      await api(`/api/admin/participantes/${button.dataset.id}/reactivar`, { method: 'POST', body: {} });
      await refresh();
      return;
    }
    if (action === 'ask-edit') {
      state.modal = { type: 'edit', id: button.dataset.id, qty: button.dataset.qty, zone: button.dataset.zone };
      paint();
      return;
    }
    if (action === 'ask-void') {
      state.modal = { type: 'reason', id: button.dataset.id, op: 'anular', title: 'Anular captura' };
      paint();
      return;
    }
    if (action === 'ask-restore') {
      state.modal = { type: 'reason', id: button.dataset.id, op: 'reactivar', title: 'Reactivar captura' };
      paint();
      return;
    }
    if (action === 'ask-delete-count') {
      state.modal = { type: 'delete-count', id: button.dataset.id, name: button.dataset.name, zones: button.dataset.zones, count: button.dataset.count };
      state.error = '';
      paint();
      return;
    }
    if (action === 'confirm-delete-count') {
      const modal = state.modal;
      if (!modal || modal.type !== 'delete-count' || state.deletingCount) return;
      state.deletingCount = true;
      state.error = '';
      paint();
      try {
        const result = await api(`/api/admin/sesiones/${state.sessionId}/participantes/${modal.id}/eliminar-conteo`, { method: 'POST', body: {} });
        state.modal = null;
        state.deletingCount = false;
        state.consolidado = [];
        state.repetidos = [];
        state.capturas = [];
        state.noSistema = null;
        state.sinContar = { total: 0, rows: [] };
        await refresh();
        const n = Number(result.eliminadas) || 0;
        toast(`Conteo de ${result.participante?.name || modal.name} eliminado: ${fmt(n)} captura${n === 1 ? '' : 's'}`);
      } catch (error) {
        state.deletingCount = false;
        state.error = error.message;
        paint();
      }
      return;
    }
    if (action === 'ask-reset') {
      state.modal = { type: 'reset' };
      state.resetText = '';
      state.error = '';
      paint();
      return;
    }
    if (action === 'load-bundled') {
      if (state.uploading) return;
      const incluido = state.catalogo?.incluido;
      const label = bundledLabel(incluido).replace('Cargar ', '');
      if (!confirm(`¿Cargar el ${label}? Reemplaza el catálogo actual. Las capturas se conservan.`)) return;
      await runUpload('Catálogo incluido en la app', () => uploadApi('/api/admin/catalogo/incluido', { method: 'POST', body: {} }));
      return;
    }
    if (action === 'upload-alert') {
      if (state.uploadStatus && !state.uploadStatus.ok) state.uploadAlert = state.uploadStatus;
      paint();
      return;
    }
    if (action === 'upload-alert-close') {
      state.uploadAlert = null;
      paint();
      return;
    }
    if (action === 'modal-close') {
      state.modal = null;
      state.resetText = '';
      paint();
    }
  } catch (error) {
    state.error = error.message;
    paint();
  }
});

app.addEventListener('change', (event) => {
  const select = event.target.closest?.('select[data-question-select]');
  if (!select) return;
  const own = select.form?.querySelector(`[data-own-question="${select.dataset.questionSelect}"]`);
  if (!own) return;
  const isOwn = select.value === '__otra__';
  own.hidden = !isOwn;
  const input = own.querySelector('input');
  if (input) {
    input.required = isOwn;
    if (isOwn) input.focus();
  }
});

app.addEventListener('input', (event) => {
  if (event.target.id === 'resetConfirm') {
    state.resetText = event.target.value;
    const go = $('#resetGo');
    if (go) go.disabled = state.resetText.trim().toUpperCase() !== 'REINICIAR';
    return;
  }
  if (event.target.id !== 'q' && event.target.id !== 'linea') return;
  if (event.target.id === 'q') state.q = event.target.value;
  if (event.target.id === 'linea') state.linea = event.target.value;
  state.refocus = event.target.id === 'q' ? '#q' : '#linea';
  clearTimeout(app._search);
  app._search = setTimeout(() => refresh(), 250);
});

async function loadRecoveryAdmin() {
  if (!state.canChangePassword) { state.recoveryAdmin = null; return; }
  try { state.recoveryAdmin = await api('/api/admin/recuperacion'); } catch { state.recoveryAdmin = null; }
}

function rememberPassword(password) {
  // Ayuda a Chrome/Edge a ofrecer "Guardar/Actualizar contraseña" aunque la página no se recargue.
  try {
    if (window.PasswordCredential && navigator.credentials?.store) {
      navigator.credentials.store(new PasswordCredential({ id: 'administrador', name: 'Administrador', password })).catch(() => {});
    }
  } catch { /* el navegador decide */ }
}

function downloadRecoveryBackup() {
  const r = state.recoveryReveal || {};
  const lines = [
    'Inventario Super Mass – CEDIS Los Reyes',
    'Respaldo de recuperación de la contraseña de administrador',
    `Fecha: ${new Date().toLocaleString('es-MX')}`,
    '',
    `Usuario: administrador`,
    `Código de recuperación: ${r.codigo || ''}`,
    r.pregunta ? `Pregunta secreta: ${r.pregunta}` : '',
    '',
    'Si olvidas tu contraseña, entra a la página de administrador, toca "¿Olvidaste tu contraseña?"',
    'y usa este código o tu respuesta secreta. Guarda este archivo en un lugar seguro.',
  ].filter((line, i, arr) => line !== '' || arr[i - 1] !== '');
  const blob = new Blob([`${lines.join('\r\n')}\r\n`], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'respaldo-recuperacion-inventario-supermass.txt';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast('Respaldo descargado');
}

async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  try {
    const estado = await fetch('/api/admin/estado', { credentials: 'same-origin', cache: 'no-store' }).then((r) => r.json());
    state.needsSetup = Boolean(estado.needsSetup);
    state.canChangePassword = Boolean(estado.canChangePassword);
    if (estado.loggedIn) {
      state.me = true;
      state.view = 'home';
      await refresh();
      return;
    }
  } catch { /* sin señal: se muestra el acceso normal */ }
  state.me = false;
  paint();
}

setInterval(() => {
  if (!state.me || state.view !== 'session' || state.modal || state.tab !== 'resumen') return;
  const active = document.activeElement;
  if (active && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) return;
  refresh(false).catch(() => {});
}, 5000);

function resetFileInputs() {
  for (const input of document.querySelectorAll('form[data-action="upload"] input[type=file]')) input.value = '';
}

function showUploadError(archivo, reason) {
  state.uploadStatus = { ok: false, archivo, reason };
  state.uploadAlert = state.uploadStatus;
  state.uploading = false;
  resetFileInputs();
  paint();
}

/** Subida de base: no cambia de pantalla en 401 para poder mostrar la alerta. */
async function uploadApi(path, options) {
  let res;
  try {
    res = await fetch(path, { method: options.method || 'GET', headers: options.headers || {}, body: options.body, credentials: 'same-origin' });
  } catch {
    throw new Error('No hay conexión con el servidor. Revisa tu internet y vuelve a intentarlo.');
  }
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  if (res.status === 401) throw new Error('Tu sesión de administrador expiró. Vuelve a iniciar sesión y sube la base otra vez.');
  if (res.status === 413) throw new Error(data.error || 'El archivo es demasiado grande.');
  if (!res.ok) throw new Error(data.error || `El servidor respondió con un error (${res.status}).`);
  return data;
}

async function runUpload(archivo, send) {
  state.uploading = true;
  state.uploadStatus = null;
  state.uploadAlert = null;
  state.uploadMsg = '';
  paint();
  try {
    const result = await send();
    state.uploadStatus = { ok: true, archivo: result.archivo || archivo, ...result };
    state.uploadAlert = state.uploadStatus;
    state.catalogo = null;
    state.uploading = false;
    resetFileInputs();
    await refresh();
  } catch (error) {
    showUploadError(archivo, error.message || 'No se pudo subir la base de datos.');
  }
}

boot();
const money = (value) => (value == null || value === '' ? '—' : `$${Number(value).toFixed(2)}`);
