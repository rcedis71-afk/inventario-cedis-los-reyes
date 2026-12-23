import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import compression from 'compression';
import multer from 'multer';
import { openDatabase, migrate } from './db.js';
import { createService, passwordsMatch, hashPassword, verifyPasswordHash } from './service.js';
import { readCatalog } from './catalog-store.js';
import { syncSeedCatalog, applyBundledSeed, bundledSeedInfo } from './seed-sync.js';
import { applyAdminPasswordReset } from './admin-reset.js';
import {
  RECOVERY_KEYS, answerMatches, codeMatches, generateRecoveryCode, getMeta, hashAnswer, hashCode,
  normalizeAnswer, recoveryStatus, setMeta,
} from './recovery.js';
import { httpError } from './http-error.js';

const COOKIE = 'admin_session';
const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

function secureRequest(req) {
  const forwarded = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return Boolean(req.secure || forwarded === 'https');
}

function setSessionCookie(res, req, token) {
  const parts = [
    `${COOKIE}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${12 * 60 * 60}`,
  ];
  if (secureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
}

function page(name, vars = {}) {
  let html = fs.readFileSync(path.join(rootDir, 'src', 'views', name), 'utf8');
  for (const [key, value] of Object.entries(vars)) html = html.replaceAll(key, value);
  return html;
}

function sendHtml(res, name, vars) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(page(name, vars));
}

const attempts = new Map();

function tooManyAttempts(ip) {
  const now = Date.now();
  const slot = attempts.get(ip) || { n: 0, reset: now + 15 * 60 * 1000 };
  if (now > slot.reset) {
    slot.n = 0;
    slot.reset = now + 15 * 60 * 1000;
  }
  attempts.set(ip, slot);
  return slot.n >= 12;
}

function recordFailure(ip) {
  const slot = attempts.get(ip);
  if (slot) slot.n += 1;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
});

function manifestFor(start) {
  return {
    name: 'Inventario Super Mass – CEDIS Los Reyes',
    short_name: 'Inventario',
    description: 'Conteo de inventario del CEDIS Los Reyes. Varias personas, un solo inventario.',
    lang: 'es-MX',
    id: '/',
    start_url: start,
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#D0181C',
    theme_color: '#D0181C',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}

export async function createApp(options = {}) {
  const root = options.root || rootDir;
  const databaseUrl = (options.databaseUrl ?? process.env.DATABASE_URL ?? '').trim();
  const sqlitePath = options.sqlitePath || process.env.SQLITE_PATH || path.join(root, 'data', 'inventario.sqlite');
  const catalogPath = options.catalogPath || process.env.CATALOG_PATH || path.join(root, 'seed', 'articulos.json');
  const adminPassword = options.adminPassword ?? process.env.ADMIN_PASSWORD ?? '';
  const sessionSecret = options.sessionSecret || process.env.SESSION_SECRET || cryptoRandom();
  // ADMIN_PASSWORD es opcional. Si no está, la contraseña se crea en la primera visita
  // (formulario "Crear contraseña de administrador") y se guarda cifrada (scrypt) en la base.
  const envPassword = String(adminPassword || '');
  if (envPassword && envPassword.length < 8) {
    throw new Error('ADMIN_PASSWORD debe tener al menos 8 caracteres.');
  }

  const db = await openDatabase({ databaseUrl, sqlitePath });
  await migrate(db);
  await syncSeedCatalog(db, catalogPath, options.logger || console);
  await applyAdminPasswordReset(db, {
    token: options.resetAdminPasswordToken ?? process.env.RESET_ADMIN_PASSWORD_TOKEN ?? '',
    envPasswordSet: Boolean(envPassword),
    log: options.logger || console,
  });
  const catalogRef = { current: await readCatalog(db) };
  const service = createService(db, catalogRef, { sessionSecret });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(compression());
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=()');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  async function requireAdmin(req, res, next) {
    try {
      const token = readCookie(req, COOKIE);
      const admin = await service.adminFromToken(token);
      if (!admin) return res.status(401).json({ error: 'Inicia sesión de administrador.' });
      req.adminToken = token;
      return next();
    } catch (error) {
      return next(error);
    }
  }

  app.get('/api/health', wrap(async (req, res) => {
    const row = await db.get('SELECT COUNT(*) AS n FROM articles');
    res.json({ ok: true, db: db.driver, articulos: Number(row?.n || 0) });
  }));

  app.get('/manifest.webmanifest', (req, res) => {
    let start = '/';
    if (typeof req.query.start === 'string' && /^\/p\/[A-Za-z0-9_-]+$/.test(req.query.start)) start = req.query.start;
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.json(manifestFor(start));
  });

  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /\n');
  });

  app.get('/', (req, res) => sendHtml(res, 'admin.html', { __START__: '/' }));
  app.get('/participante.html', (req, res) => sendHtml(res, 'participante.html', { __START__: encodeURIComponent('/') }));
  app.get('/p/:token', (req, res) => {
    const start = `/p/${req.params.token}`;
    sendHtml(res, 'participante.html', { __START__: encodeURIComponent(start) });
  });

  const META_KEY = 'admin_password_hash';

  async function storedPasswordHash() {
    const row = await db.get('SELECT meta_value FROM app_meta WHERE key = ?', [META_KEY]);
    return row?.meta_value || '';
  }

  async function passwordMode() {
    if (envPassword) return 'env';
    return (await storedPasswordHash()) ? 'db' : 'setup';
  }

  function checkNewPassword(password, confirm) {
    if (typeof password !== 'string' || password.length < 8) {
      throw httpError(400, 'La contraseña debe tener al menos 8 caracteres.');
    }
    if (password.length > 200) throw httpError(400, 'La contraseña es demasiado larga.');
    if (password !== password.trim()) {
      throw httpError(400, 'La contraseña no puede empezar ni terminar con espacios. Quítalos y vuelve a escribirla.');
    }
    if (confirm !== undefined && confirm !== password) {
      throw httpError(400, 'Las contraseñas no coinciden.');
    }
  }

  async function passwordIsValid(password) {
    if (typeof password !== 'string' || !password) return false;
    if (envPassword) return passwordsMatch(password, envPassword);
    const stored = await storedPasswordHash();
    if (!stored) return false;
    return verifyPasswordHash(password, stored);
  }

  // Estado público del acceso de administrador (no revela la contraseña).
  app.get('/api/admin/estado', wrap(async (req, res) => {
    const mode = await passwordMode();
    const admin = await service.adminFromToken(readCookie(req, COOKIE));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      needsSetup: mode === 'setup',
      passwordSource: mode === 'env' ? 'servidor' : (mode === 'db' ? 'base' : 'ninguna'),
      canChangePassword: mode !== 'env',
      loggedIn: Boolean(admin),
    });
  }));

  // Primera vez: crear la contraseña. Solo funciona si no hay ADMIN_PASSWORD ni contraseña guardada.
  app.post('/api/admin/configurar', wrap(async (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'local';
    if (tooManyAttempts(ip)) throw httpError(429, 'Demasiados intentos. Espera unos minutos.');
    const { password, confirm, pregunta, respuesta } = req.body || {};
    const mode = await passwordMode();
    if (mode !== 'setup') {
      throw httpError(409, 'La contraseña de administrador ya está creada. Entra con ella.');
    }
    checkNewPassword(password, confirm);
    const question = String(pregunta ?? '').trim().replace(/\s+/g, ' ').slice(0, 160);
    if (question.length < 5) throw httpError(400, 'Elige o escribe una pregunta secreta de recuperación.');
    if (normalizeAnswer(respuesta).length < 3) throw httpError(400, 'La respuesta secreta debe tener al menos 3 caracteres.');
    const hashed = await hashPassword(password);
    const answerHash = await hashAnswer(respuesta);
    const recoveryCode = generateRecoveryCode();
    const codeHash = await hashCode(recoveryCode);
    // Inserción solo si no existe: si dos personas envían al mismo tiempo, solo la primera gana.
    const inserted = await db.run(
      'INSERT INTO app_meta (key, meta_value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING',
      [META_KEY, hashed],
    );
    if (!inserted.changes) {
      throw httpError(409, 'La contraseña de administrador ya está creada. Entra con ella.');
    }
    await setMeta(db, RECOVERY_KEYS.question, question);
    await setMeta(db, RECOVERY_KEYS.answer, answerHash);
    await setMeta(db, RECOVERY_KEYS.code, codeHash);
    const session = await service.login();
    setSessionCookie(res, req, session.token);
    res.json({ ok: true, recuperacion: { pregunta: question, codigo: recoveryCode } });
  }));

  app.post('/api/admin/login', wrap(async (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'local';
    if (tooManyAttempts(ip)) throw httpError(429, 'Demasiados intentos. Espera unos minutos.');
    if ((await passwordMode()) === 'setup') {
      throw httpError(409, 'Todavía no hay contraseña de administrador. Créala primero.');
    }
    const password = req.body?.password;
    if (!(await passwordIsValid(password))) {
      recordFailure(ip);
      const spaced = typeof password === 'string' && password !== password.trim()
        && ((await passwordIsValid(password.trim())) );
      throw httpError(401, spaced
        ? 'Contraseña incorrecta: tiene espacios al inicio o al final. Bórralos y vuelve a intentar.'
        : 'Contraseña incorrecta. Si la llenó el navegador, toca "Mostrar" para revisar qué escribió, o usa "¿Olvidaste tu contraseña?".');
    }
    const session = await service.login();
    setSessionCookie(res, req, session.token);
    res.json({ ok: true });
  }));

  // Cambiar la contraseña (solo con sesión de administrador). No aplica si la define ADMIN_PASSWORD.
  app.post('/api/admin/contrasena', requireAdmin, wrap(async (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'local';
    if (tooManyAttempts(ip)) throw httpError(429, 'Demasiados intentos. Espera unos minutos.');
    if (envPassword) {
      throw httpError(409, 'La contraseña está definida en el servidor (ADMIN_PASSWORD) y no se puede cambiar aquí.');
    }
    const { current, password, confirm } = req.body || {};
    if (!(await passwordIsValid(current))) {
      recordFailure(ip);
      throw httpError(403, 'La contraseña actual no es correcta.');
    }
    checkNewPassword(password, confirm);
    const hashed = await hashPassword(password);
    await db.run(
      'INSERT INTO app_meta (key, meta_value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET meta_value = excluded.meta_value',
      [META_KEY, hashed],
    );
    // Cierra las demás sesiones de administrador; la actual sigue abierta.
    await db.run('DELETE FROM admin_sessions WHERE token_hash <> ?', [service.hashToken(req.adminToken)]);
    res.json({ ok: true });
  }));


  // Recuperación: estado público (solo dice si hay pregunta/código y el texto de la pregunta).
  app.get('/api/admin/recuperacion/estado', wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const mode = await passwordMode();
    if (mode === 'env') {
      res.json({ ok: true, disponible: false, motivo: 'La contraseña está definida en el servidor (ADMIN_PASSWORD).' });
      return;
    }
    const status = await recoveryStatus(db);
    res.json({
      ok: true,
      disponible: mode === 'db' && (status.tienePregunta || status.tieneCodigo),
      configurada: mode === 'db',
      pregunta: status.pregunta,
      tienePregunta: status.tienePregunta,
      tieneCodigo: status.tieneCodigo,
    });
  }));

  const recoveryAttempts = new Map();
  function recoveryBlocked(ip) {
    const now = Date.now();
    const slot = recoveryAttempts.get(ip);
    if (!slot || now > slot.reset) return false;
    return slot.n >= 10;
  }
  function recordRecoveryFailure(ip) {
    const now = Date.now();
    let slot = recoveryAttempts.get(ip);
    if (!slot || now > slot.reset) slot = { n: 0, reset: now + 15 * 60 * 1000 };
    slot.n += 1;
    recoveryAttempts.set(ip, slot);
  }

  // Restablecer con pregunta secreta o código de recuperación.
  app.post('/api/admin/restablecer', wrap(async (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'local';
    if (recoveryBlocked(ip)) throw httpError(429, 'Demasiados intentos fallidos. Espera 15 minutos y vuelve a intentar.');
    if (envPassword) throw httpError(409, 'La contraseña está definida en el servidor (ADMIN_PASSWORD) y no se puede restablecer aquí.');
    if ((await passwordMode()) === 'setup') throw httpError(409, 'Todavía no hay contraseña de administrador. Créala primero.');
    const { metodo, respuesta, codigo, password, confirm } = req.body || {};
    checkNewPassword(password, confirm);
    let newCode = null;
    if (metodo === 'pregunta') {
      const stored = await getMeta(db, RECOVERY_KEYS.answer);
      if (!stored) throw httpError(409, 'No hay pregunta secreta configurada. Usa el código de recuperación.');
      if (!(await answerMatches(respuesta, stored))) {
        recordRecoveryFailure(ip);
        throw httpError(401, 'La respuesta secreta no es correcta.');
      }
    } else if (metodo === 'codigo') {
      const stored = await getMeta(db, RECOVERY_KEYS.code);
      if (!stored) throw httpError(409, 'No hay código de recuperación configurado. Usa la pregunta secreta.');
      if (!(await codeMatches(codigo, stored))) {
        recordRecoveryFailure(ip);
        throw httpError(401, 'El código de recuperación no es correcto.');
      }
      newCode = generateRecoveryCode();
    } else {
      throw httpError(400, 'Elige si quieres restablecer con la pregunta secreta o con el código de recuperación.');
    }
    const hashed = await hashPassword(password);
    await setMeta(db, META_KEY, hashed);
    if (newCode) await setMeta(db, RECOVERY_KEYS.code, await hashCode(newCode));
    await db.run('DELETE FROM admin_sessions');
    recoveryAttempts.delete(ip);
    const session = await service.login();
    setSessionCookie(res, req, session.token);
    res.json({ ok: true, codigoNuevo: newCode });
  }));

  // Panel: ver estado de recuperación.
  app.get('/api/admin/recuperacion', requireAdmin, wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (envPassword) { res.json({ disponible: false }); return; }
    res.json({ disponible: true, ...(await recoveryStatus(db)) });
  }));

  // Panel: guardar o cambiar pregunta y respuesta secreta.
  app.post('/api/admin/recuperacion/pregunta', requireAdmin, wrap(async (req, res) => {
    if (envPassword) throw httpError(409, 'La contraseña está definida en el servidor (ADMIN_PASSWORD).');
    const question = String(req.body?.pregunta ?? '').trim().replace(/\s+/g, ' ').slice(0, 160);
    if (question.length < 5) throw httpError(400, 'Elige o escribe una pregunta secreta.');
    if (normalizeAnswer(req.body?.respuesta).length < 3) throw httpError(400, 'La respuesta secreta debe tener al menos 3 caracteres.');
    await setMeta(db, RECOVERY_KEYS.question, question);
    await setMeta(db, RECOVERY_KEYS.answer, await hashAnswer(req.body.respuesta));
    res.json({ ok: true, pregunta: question });
  }));

  // Panel: generar un código de recuperación nuevo (el anterior deja de servir).
  app.post('/api/admin/recuperacion/codigo', requireAdmin, wrap(async (req, res) => {
    if (envPassword) throw httpError(409, 'La contraseña está definida en el servidor (ADMIN_PASSWORD).');
    const code = generateRecoveryCode();
    await setMeta(db, RECOVERY_KEYS.code, await hashCode(code));
    res.json({ ok: true, codigo: code });
  }));

  app.post('/api/admin/logout', wrap(async (req, res) => {
    await service.logout(readCookie(req, COOKIE));
    clearSessionCookie(res);
    res.json({ ok: true });
  }));

  app.get('/api/admin/yo', requireAdmin, (req, res) => res.json({ ok: true }));

  app.get('/api/admin/sesiones', requireAdmin, wrap(async (req, res) => {
    res.json({ sesiones: await service.listSessions() });
  }));

  app.post('/api/admin/sesiones', requireAdmin, wrap(async (req, res) => {
    const session = await service.createSession({ name: req.body?.name, date: req.body?.date });
    res.status(201).json(session);
  }));

  app.post('/api/admin/sesiones/:id/cerrar', requireAdmin, wrap(async (req, res) => {
    res.json(await service.setSessionStatus(req.params.id, 'closed'));
  }));

  app.post('/api/admin/sesiones/:id/reiniciar', requireAdmin, wrap(async (req, res) => {
    if (String(req.body?.confirmacion || '').trim().toUpperCase() !== 'REINICIAR') {
      throw httpError(400, 'Escribe REINICIAR para confirmar.');
    }
    res.json(await service.resetSession(req.params.id));
  }));

  app.post('/api/admin/sesiones/:id/reabrir', requireAdmin, wrap(async (req, res) => {
    res.json(await service.setSessionStatus(req.params.id, 'open'));
  }));

  app.get('/api/admin/sesiones/:id/resumen', requireAdmin, wrap(async (req, res) => {
    res.json(await service.resumen(req.params.id));
  }));

  app.get('/api/admin/sesiones/:id/consolidado', requireAdmin, wrap(async (req, res) => {
    res.json(await service.consolidado(req.params.id, {
      q: String(req.query.q || ''),
      line: String(req.query.linea || ''),
      onlyConflicts: req.query.solo === 'repetidos',
    }));
  }));

  app.get('/api/admin/sesiones/:id/repetidos', requireAdmin, wrap(async (req, res) => {
    res.json({ repetidos: await service.repetidos(req.params.id) });
  }));

  app.get('/api/admin/sesiones/:id/sin-contar', requireAdmin, wrap(async (req, res) => {
    res.json(await service.sinContar(req.params.id, {
      q: String(req.query.q || ''),
      line: String(req.query.linea || ''),
      limit: Math.min(Number(req.query.limite) || 200, 2000),
    }));
  }));

  app.get('/api/admin/sesiones/:id/capturas', requireAdmin, wrap(async (req, res) => {
    res.json({ capturas: await service.capturas(req.params.id, { q: String(req.query.q || '') }) });
  }));

  app.get('/api/admin/sesiones/:id/no-sistema', requireAdmin, wrap(async (req, res) => {
    res.json(await service.noSistema(req.params.id));
  }));

  app.get('/api/admin/sesiones/:id/historial', requireAdmin, wrap(async (req, res) => {
    res.json({ historial: await service.auditoria(req.params.id) });
  }));

  app.get('/api/admin/sesiones/:id/participantes', requireAdmin, wrap(async (req, res) => {
    res.json({ participantes: await service.listParticipants(req.params.id, req) });
  }));

  app.post('/api/admin/sesiones/:id/participantes', requireAdmin, wrap(async (req, res) => {
    const created = await service.createParticipant(req.params.id, {
      name: req.body?.name,
      zones: req.body?.zones,
    }, req);
    res.status(201).json(created);
  }));

  app.patch('/api/admin/participantes/:id', requireAdmin, wrap(async (req, res) => {
    res.json(await service.updateParticipant(req.params.id, { name: req.body?.name, zones: req.body?.zones }));
  }));

  // Eliminar el conteo de un solo participante (sus capturas), conservando su enlace.
  app.post('/api/admin/sesiones/:id/participantes/:participanteId/eliminar-conteo', requireAdmin, wrap(async (req, res) => {
    res.json(await service.deleteParticipantCounts(req.params.id, req.params.participanteId));
  }));

  app.post('/api/admin/participantes/:id/anular', requireAdmin, wrap(async (req, res) => {
    res.json(await service.setParticipantStatus(req.params.id, 'revoked'));
  }));

  app.post('/api/admin/participantes/:id/reactivar', requireAdmin, wrap(async (req, res) => {
    res.json(await service.setParticipantStatus(req.params.id, 'active'));
  }));

  app.patch('/api/admin/capturas/:id', requireAdmin, wrap(async (req, res) => {
    res.json(await service.editLine(req.params.id, req.body || {}));
  }));

  app.post('/api/admin/capturas/:id/anular', requireAdmin, wrap(async (req, res) => {
    res.json(await service.setLineStatus(req.params.id, 'void', {
      reason: req.body?.reason,
      actorType: 'admin',
      actorName: 'Administrador',
    }));
  }));

  app.post('/api/admin/capturas/:id/reactivar', requireAdmin, wrap(async (req, res) => {
    res.json(await service.setLineStatus(req.params.id, 'active', {
      reason: req.body?.reason,
      actorType: 'admin',
      actorName: 'Administrador',
    }));
  }));

  app.get('/api/admin/sesiones/:id/export.xlsx', requireAdmin, wrap(async (req, res) => {
    const file = await service.exportSession(req.params.id);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.buffer);
  }));

  app.get('/api/admin/sesiones/:id/altas.xlsx', requireAdmin, wrap(async (req, res) => {
    const file = await service.exportAltas(req.params.id);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.buffer);
  }));

  app.get('/api/admin/catalogo', requireAdmin, wrap(async (req, res) => {
    res.json({ ...(await service.catalogInfo()), incluido: await bundledSeedInfo(catalogPath) });
  }));

  app.post('/api/admin/catalogo', requireAdmin, (req, res, next) => {
    upload.single('file')(req, res, (error) => {
      if (error?.code === 'LIMIT_FILE_SIZE') {
        return next(httpError(413, 'El archivo pesa más de 15 MB. Guarda solo la hoja de artículos o expórtalo de nuevo. La base anterior se conservó intacta.'));
      }
      if (error) return next(httpError(400, 'No se pudo recibir el archivo. Usa Excel (.xlsx), CSV o JSON. La base anterior se conservó intacta.'));
      return next();
    });
  }, wrap(async (req, res) => {
    if (!req.file) throw httpError(400, 'Elige un archivo de catálogo.');
    const result = await service.importCatalog(req.file.originalname, req.file.buffer);
    res.json(result);
  }));

  // Catálogo incluido en la app: información para el botón y aplicación a petición del administrador.
  app.get('/api/admin/catalogo/incluido', requireAdmin, wrap(async (req, res) => {
    res.json({ incluido: await bundledSeedInfo(catalogPath) });
  }));

  app.post('/api/admin/catalogo/incluido', requireAdmin, wrap(async (req, res) => {
    const result = await applyBundledSeed(db, catalogPath);
    catalogRef.current = await readCatalog(db);
    await service.auditCatalogReload(result);
    res.json({ ok: true, ...result, version: catalogRef.current.version });
  }));

  app.get('/api/p/:token', wrap(async (req, res) => {
    res.json(await service.bootstrap(req.params.token));
  }));

  app.post('/api/p/:token/entrar', wrap(async (req, res) => {
    res.json(await service.join(req.params.token, req.body?.name));
  }));

  app.get('/api/p/:token/catalogo', wrap(async (req, res) => {
    res.json(await service.participantCatalog(req.params.token));
  }));

  app.get('/api/p/:token/conteos', wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await service.participantCounts(req.params.token, String(req.query.codigo || '')));
  }));

  app.post('/api/p/:token/sync', wrap(async (req, res) => {
    res.json(await service.sync(req.params.token, req.body?.lines));
  }));

  app.post('/api/p/:token/capturas/:clientId/anular', wrap(async (req, res) => {
    res.json(await service.voidOwnLine(req.params.token, req.params.clientId, req.body?.reason));
  }));

  app.use(express.static(path.join(root, 'public'), {
    index: false,
    setHeaders(res, filePath) {
      if (filePath.endsWith(`${path.sep}sw.js`)) res.setHeader('Cache-Control', 'no-cache');
    },
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'No encontré ese recurso.' }));

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status || (error.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500) console.error(error);
    const body = {
      error: status >= 500 ? 'Error interno. Intenta de nuevo.' : (error.message || 'No se pudo completar.'),
    };
    if (error.code) body.code = error.code;
    res.status(status).json(body);
  });

  return {
    app,
    db,
    service,
    async close() {
      await db.close();
    },
  };
}

function cryptoRandom() {
  return `dev-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}
