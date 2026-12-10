import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import compression from 'compression';
import multer from 'multer';
import { openDatabase, migrate } from './db.js';
import { createService, passwordsMatch } from './service.js';
import { readCatalog, writeCatalog } from './catalog-store.js';
import { parseCatalogBuffer } from './catalog-io.js';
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
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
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
  if (!adminPassword || String(adminPassword).length < 8) {
    throw new Error('ADMIN_PASSWORD debe tener al menos 8 caracteres.');
  }

  const db = await openDatabase({ databaseUrl, sqlitePath });
  await migrate(db);
  const existing = await db.get('SELECT COUNT(*) AS n FROM articles');
  if (Number(existing?.n || 0) === 0) {
    if (!fs.existsSync(catalogPath)) {
      throw new Error(`No encontré el catálogo inicial en ${catalogPath}`);
    }
    const parsed = await parseCatalogBuffer(path.basename(catalogPath), fs.readFileSync(catalogPath));
    await writeCatalog(db, parsed);
  }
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

  app.post('/api/admin/login', wrap(async (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'local';
    if (tooManyAttempts(ip)) throw httpError(429, 'Demasiados intentos. Espera unos minutos.');
    const password = req.body?.password;
    if (typeof password !== 'string' || !passwordsMatch(password, adminPassword)) {
      recordFailure(ip);
      throw httpError(401, 'Contraseña incorrecta.');
    }
    const session = await service.login(password);
    setSessionCookie(res, req, session.token);
    res.json({ ok: true });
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

  app.get('/api/admin/catalogo', requireAdmin, (req, res) => {
    res.json(service.catalogMeta());
  });

  app.post('/api/admin/catalogo', requireAdmin, (req, res, next) => {
    upload.single('file')(req, res, (error) => {
      if (error) return next(httpError(400, 'No se pudo leer el archivo. Usa Excel, CSV o JSON de hasta 8 MB.'));
      return next();
    });
  }, wrap(async (req, res) => {
    if (!req.file) throw httpError(400, 'Elige un archivo de catálogo.');
    const result = await service.importCatalog(req.file.originalname, req.file.buffer);
    res.json(result);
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
