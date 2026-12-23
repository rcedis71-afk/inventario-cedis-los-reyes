import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { httpError } from './http-error.js';
import { readCatalog, writeCatalog, toPublicArticle } from './catalog-store.js';
import { parseCatalogBuffer, validateCatalog } from './catalog-io.js';
import { markCatalogManual } from './seed-sync.js';
import { SIN_CLASIFICAR, buildDepartmentIndex, suggestDepartment } from '../public/js/department.js';
import { consolidate, uncountedArticles, progressOf } from './consolidate.js';
import { buildAltasWorkbook, buildWorkbook } from './xlsx-export.js';
import { parseZones, round3 } from '../public/js/text.js';

const SESSION_MS = 12 * 60 * 60 * 1000;
const RESET_MESSAGE = 'El administrador reinició este inventario. Esta captura anterior ya no se envía.';
const CLEARED_MESSAGE = 'El administrador eliminó tu conteo. Esta captura anterior ya no se envía; puedes volver a contar.';

function nowIso() {
  return new Date().toISOString();
}

export function passwordsMatch(input, expected) {
  const left = crypto.createHash('sha256').update(String(input), 'utf8').digest();
  const right = crypto.createHash('sha256').update(String(expected), 'utf8').digest();
  return crypto.timingSafeEqual(left, right);
}

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function scryptAsync(password, salt, keylen, opts) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, keylen, { ...opts, maxmem: 64 * 1024 * 1024 }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

// Formato guardado: scrypt$N$r$p$sal$hash (base64url). Nunca se guarda la contraseña en claro.
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.keylen, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPasswordHash(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltText, keyText] = parts;
  const salt = Buffer.from(saltText, 'base64url');
  const expected = Buffer.from(keyText, 'base64url');
  if (!salt.length || !expected.length) return false;
  const key = await scryptAsync(password, salt, expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return crypto.timingSafeEqual(key, expected);
}

export function newToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function hashToken(token, sessionSecret) {
  return crypto.createHash('sha256').update(`${sessionSecret}\n${token}`).digest('hex');
}

function num(value) {
  return Number(value || 0);
}

function readZones(text) {
  try {
    const value = JSON.parse(text || '[]');
    return Array.isArray(value) ? value.map((zone) => String(zone)) : [];
  } catch {
    return [];
  }
}

function mapSession(row) {
  return {
    id: row.id,
    name: row.name,
    date: row.session_date,
    status: row.status,
    createdAt: row.created_at,
    closedAt: row.closed_at,
    epoch: Number(row.count_epoch || 0),
    resetAt: row.reset_at || null,
  };
}

function mapParticipant(row) {
  return {
    id: row.id,
    sessionId: row.session_id,
    name: row.name || '',
    status: row.status,
    zones: readZones(row.zones),
    createdAt: row.created_at,
    joinedAt: row.joined_at,
    revokedAt: row.revoked_at,
    lastSeenAt: row.last_seen_at,
    ...(row.total_lines === undefined ? {} : { totalLines: Number(row.total_lines || 0) }),
  };
}

function mapLine(row) {
  return {
    id: row.id,
    clientId: row.client_id,
    sessionId: row.session_id,
    participantId: row.participant_id,
    participantName: row.participant_name || '',
    articleCode: row.article_code,
    description: row.description,
    lineName: row.line_name || '',
    unit: row.unit || '',
    zone: row.zone,
    qty: Number(row.qty),
    qtyBoxes: row.qty_boxes == null ? null : Number(row.qty_boxes),
    piecesPerBox: row.pieces_per_box == null ? null : Number(row.pieces_per_box),
    inputMode: row.input_mode,
    unknown: Number(row.unknown_item) === 1,
    note: row.note || '',
    department: row.department || '',
    unitCost: row.unit_cost == null ? null : Number(row.unit_cost),
    status: row.status,
    capturedAt: row.captured_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    voidedAt: row.voided_at,
    voidedBy: row.voided_by,
    voidReason: row.void_reason || '',
  };
}

const LINE_SELECT = `
SELECT l.id, l.client_id, l.session_id, l.participant_id, p.name AS participant_name,
       l.article_code, l.description, l.line_name, l.unit, l.zone, l.qty, l.qty_boxes,
       l.pieces_per_box, l.input_mode, l.unknown_item, l.note, l.department, l.unit_cost, l.status, l.captured_at,
       l.created_at, l.updated_at, l.voided_at, l.voided_by, l.void_reason
FROM count_lines l
JOIN participants p ON p.id = l.participant_id
`;

// ¿La captura se hizo después del último reinicio? Usa la hora del teléfono tal cual viene.
function capturedAfterReset(input, resetAt) {
  if (!resetAt) return false;
  const raw = input?.capturedAt || input?.captured_at;
  const date = new Date(raw || '');
  if (Number.isNaN(date.getTime())) return false;
  return date.toISOString() >= String(resetAt);
}

export const NO_CODE_PREFIX = 'SC-';

// Clave para artículos "no en sistema" sin código: SC- + huella de la descripción normalizada.
export function noCodeKey(description) {
  const normText = String(description || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  return NO_CODE_PREFIX + crypto.createHash('sha1').update(normText).digest('hex').slice(0, 12).toUpperCase();
}

export function displayCode(code) {
  return String(code || '').startsWith(NO_CODE_PREFIX) ? '' : String(code || '');
}

function captureTime(input) {
  const date = new Date(input || '');
  if (Number.isNaN(date.getTime())) return nowIso();
  const now = Date.now();
  if (date.getTime() > now + 24 * 60 * 60 * 1000) return nowIso();
  if (date.getTime() < now - 2 * 365 * 24 * 60 * 60 * 1000) return nowIso();
  return date.toISOString();
}

function publicBase(req) {
  const forwarded = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwarded || req.protocol || 'http';
  const host = ((req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0]).trim();
  return `${proto}://${host}`;
}

export function createService(db, catalogRef, { sessionSecret }) {
  const hash = (token) => hashToken(token, sessionSecret);

  function catalog() {
    return catalogRef.current;
  }

  let deptCache = { source: null, index: null };
  function departmentIndex() {
    const current = catalog();
    if (deptCache.source !== current) {
      deptCache = { source: current, index: buildDepartmentIndex(current.articles) };
    }
    return deptCache.index;
  }

  async function reloadCatalog() {
    catalogRef.current = await readCatalog(db);
    return catalogRef.current;
  }

  async function audit(tx, entry) {
    await tx.run(
      `INSERT INTO audit_log
        (id, session_id, actor_type, actor_id, actor_name, action, entity, entity_id, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        entry.sessionId || null,
        entry.actorType,
        entry.actorId || null,
        entry.actorName || null,
        entry.action,
        entry.entity,
        entry.entityId || null,
        entry.detail ? JSON.stringify(entry.detail) : null,
        nowIso(),
      ],
    );
  }

  async function mustSession(id) {
    const row = await db.get(
      'SELECT id, name, session_date, status, created_at, closed_at, count_epoch, reset_at FROM inventory_sessions WHERE id = ?',
      [id],
    );
    if (!row) throw httpError(404, 'No encontré ese inventario.');
    return row;
  }

  async function loadLines(sessionId) {
    const rows = await db.all(`${LINE_SELECT} WHERE l.session_id = ? ORDER BY l.captured_at ASC, l.created_at ASC`, [sessionId]);
    return rows.map(mapLine);
  }

  async function loadParticipants(sessionId) {
    const rows = await db.all(
      `SELECT p.id, p.session_id, p.name, p.token, p.status, p.zones, p.created_at, p.joined_at, p.revoked_at, p.last_seen_at,
              (SELECT COUNT(*) FROM count_lines l WHERE l.participant_id = p.id) AS total_lines
       FROM participants p WHERE p.session_id = ? ORDER BY p.created_at ASC`,
      [sessionId],
    );
    return rows;
  }

  function participantStats(participants, lines) {
    return participants.map((row) => {
      const person = mapParticipant(row);
      const mine = lines.filter((line) => line.participantId === person.id && line.status === 'active');
      const articles = new Set(mine.map((line) => line.articleCode));
      return {
        ...person,
        activeLines: mine.length,
        articles: articles.size,
        qty: round3(mine.reduce((sum, line) => sum + line.qty, 0)),
      };
    });
  }

  function prepareLine(input) {
    const clientId = String(input.clientId || input.client_id || '').trim();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(clientId)) throw httpError(400, 'Identificador de captura no válido.');
    let articleCode = String(input.articleCode || input.article_code || '').trim();
    const manual = Boolean(input.manual) || Boolean(input.noEnCatalogo) || Boolean(input.no_en_catalogo);
    const manualDescription = String(input.description || '').trim().slice(0, 180);
    if (manual && !articleCode) {
      // Sin código de barras: clave estable a partir de la descripción, para que
      // dos personas que registran el mismo producto queden juntas.
      if (manualDescription.length < 2) throw httpError(400, 'Escribe la descripción del producto.');
      articleCode = noCodeKey(manualDescription);
    }
    if (!/^[A-Za-z0-9._-]{1,40}$/.test(articleCode)) throw httpError(400, 'Código de artículo no válido.');
    if (manual && manualDescription.length < 2 && !catalog().index.byCode.get(articleCode)) {
      throw httpError(400, 'Escribe la descripción del producto.');
    }
    const zone = String(input.zone || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!zone) throw httpError(400, 'Indica la zona (pasillo, rack o bodega).');
    let article = catalog().index.byCode.get(articleCode);
    if (!article) {
      const hit = catalog().index.byBarcode.get(articleCode);
      if (hit) {
        article = hit.article;
        articleCode = article.code;
      }
    }
    const description = article
      ? article.description
      : (manualDescription || 'ARTÍCULO NO EN CATÁLOGO');
    const note = String(input.note ?? input.nota ?? '').trim().replace(/\s+/g, ' ').slice(0, 240);
    // Departamento y costo unitario solo aplican a artículos que no están en el sistema.
    let department = '';
    let unitCost = null;
    if (!article) {
      department = String(input.department ?? input.departamento ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
      if (!department) {
        department = suggestDepartment(description, departmentIndex()).line || SIN_CLASIFICAR;
      }
      const rawCost = input.unitCost ?? input.costoUnitario ?? input.costo_unitario;
      if (rawCost !== undefined && rawCost !== null && String(rawCost).trim() !== '') {
        const cost = Number(String(rawCost).replace(/[$,\s]/g, ''));
        if (!Number.isFinite(cost) || cost < 0 || cost > 1e7) throw httpError(400, 'Revisa el costo unitario.');
        unitCost = Math.round(cost * 100) / 100;
      }
    }
    const lineName = article?.line || '';
    const unit = article?.unit || '';
    const mode = String(input.inputMode || input.input_mode || '').toLowerCase();
    let qty;
    let qtyBoxes = null;
    let piecesPerBox = null;
    let inputMode;
    if (mode === 'cajas') {
      const boxes = Number(input.qtyBoxes ?? input.qty_boxes);
      const perBox = Number(input.piecesPerBox ?? input.pieces_per_box);
      if (!(boxes > 0) || !(perBox > 0) || boxes > 100000 || perBox > 100000) {
        throw httpError(400, 'Revisa las cajas y las piezas por caja.');
      }
      if (article) {
        const known = (article.equivalences || []).some((item) => Math.abs(Number(item.qty) - perBox) < 0.001);
        if (!known) throw httpError(400, 'Esa presentación no está en el catálogo.');
      }
      qtyBoxes = round3(boxes);
      piecesPerBox = round3(perBox);
      qty = round3(qtyBoxes * piecesPerBox);
      inputMode = 'cajas';
    } else {
      qty = round3(input.qty);
      if (!(qty > 0) || qty > 1e9) throw httpError(400, 'Cantidad no válida.');
      const unitName = unit.toUpperCase();
      inputMode = mode === 'peso' || unitName === 'KG' || unitName === 'KGS' ? 'peso' : 'piezas';
    }
    return {
      clientId,
      articleCode,
      description,
      lineName,
      unit,
      zone,
      qty,
      qtyBoxes,
      piecesPerBox,
      inputMode,
      unknown: !article,
      note,
      department,
      unitCost,
      capturedAt: captureTime(input.capturedAt || input.captured_at),
    };
  }

  async function withQr(rows, req) {
    const base = publicBase(req);
    const list = [];
    for (const row of rows) {
      const person = mapParticipant(row);
      const joinUrl = `${base}/p/${row.token}`;
      const qrDataUrl = await QRCode.toDataURL(joinUrl, {
        margin: 1,
        width: 280,
        color: { dark: '#181818', light: '#ffffff' },
      });
      list.push({ ...person, joinUrl, qrDataUrl });
    }
    return list;
  }

  return {
    reloadCatalog,
    passwordsMatch,
    hashToken: hash,

    async login(password) {
      const token = newToken(32);
      const created = nowIso();
      const expires = new Date(Date.now() + SESSION_MS).toISOString();
      await db.run('DELETE FROM admin_sessions WHERE expires_at < ?', [created]);
      await db.run(
        'INSERT INTO admin_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)',
        [hash(token), created, expires],
      );
      return { token, expires };
    },

    async logout(token) {
      if (!token) return;
      await db.run('DELETE FROM admin_sessions WHERE token_hash = ?', [hash(token)]);
    },

    async adminFromToken(token) {
      if (!token) return null;
      const row = await db.get(
        'SELECT token_hash, expires_at FROM admin_sessions WHERE token_hash = ?',
        [hash(token)],
      );
      if (!row) return null;
      if (row.expires_at < nowIso()) {
        await db.run('DELETE FROM admin_sessions WHERE token_hash = ?', [row.token_hash]);
        return null;
      }
      return { ok: true };
    },

    async listSessions() {
      const rows = await db.all(
        'SELECT id, name, session_date, status, created_at, closed_at, count_epoch, reset_at FROM inventory_sessions ORDER BY created_at DESC',
      );
      const total = catalog().articles.length;
      const list = [];
      for (const row of rows) {
        const counts = await db.get(
          `SELECT
             (SELECT COUNT(*) FROM participants p WHERE p.session_id = ? AND p.status != 'revoked') AS participants,
             (SELECT COUNT(*) FROM count_lines l WHERE l.session_id = ? AND l.status = 'active') AS active_lines,
             (SELECT COUNT(DISTINCT l.article_code) FROM count_lines l WHERE l.session_id = ? AND l.status = 'active' AND l.unknown_item = 0) AS articles_counted`,
          [row.id, row.id, row.id],
        );
        list.push({
          ...mapSession(row),
          participants: num(counts.participants),
          activeLines: num(counts.active_lines),
          articlesCounted: num(counts.articles_counted),
          articlesTotal: total,
        });
      }
      return list;
    },

    async createSession({ name, date }) {
      const cleanName = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
      if (cleanName.length < 2) throw httpError(400, 'Ponle un nombre al inventario.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw httpError(400, 'La fecha no es válida.');
      const id = crypto.randomUUID();
      const created = nowIso();
      await db.transaction(async (tx) => {
        await tx.run(
          'INSERT INTO inventory_sessions (id, name, session_date, status, created_at) VALUES (?, ?, ?, ?, ?)',
          [id, cleanName, date, 'open', created],
        );
        await audit(tx, {
          sessionId: id,
          actorType: 'admin',
          actorName: 'Administrador',
          action: 'sesion.crear',
          entity: 'sesion',
          entityId: id,
          detail: { name: cleanName, date },
        });
      });
      return mapSession(await mustSession(id));
    },

    // Reiniciar inventario: borra todas sus capturas, pero conserva el inventario,
    // los enlaces de participantes y sus zonas. Sube la "época" para que los teléfonos
    // no vuelvan a subir capturas viejas de su cola sin señal.
    async resetSession(id) {
      await mustSession(id);
      let deleted = 0;
      let epoch = 0;
      await db.transaction(async (tx) => {
        const row = await tx.get('SELECT count_epoch FROM inventory_sessions WHERE id = ?', [id]);
        epoch = Number(row?.count_epoch || 0) + 1;
        const stamp = nowIso();
        const lines = await tx.all('SELECT client_id FROM count_lines WHERE session_id = ?', [id]);
        for (const line of lines) {
          await tx.run(
            `INSERT INTO reset_discards (session_id, client_id, discarded_at) VALUES (?, ?, ?)
             ON CONFLICT (session_id, client_id) DO NOTHING`,
            [id, line.client_id, stamp],
          );
        }
        const result = await tx.run('DELETE FROM count_lines WHERE session_id = ?', [id]);
        deleted = Number(result.changes || 0);
        await tx.run('UPDATE inventory_sessions SET count_epoch = ?, reset_at = ? WHERE id = ?', [epoch, stamp, id]);
        await audit(tx, {
          sessionId: id,
          actorType: 'admin',
          actorName: 'Administrador',
          action: 'inventario.reiniciar',
          entity: 'inventario',
          entityId: id,
          detail: { capturasBorradas: deleted, epoca: epoch },
        });
      });
      return { session: mapSession(await mustSession(id)), capturasBorradas: deleted, epoch };
    },

    // Eliminar el conteo de UN participante: borra solo sus capturas (del catálogo y
    // "Para dar de alta"), conserva su enlace y zonas, y deja marca para que su teléfono
    // no vuelva a subir las capturas anteriores desde la cola sin señal.
    async deleteParticipantCounts(sessionId, participantId) {
      await mustSession(sessionId);
      const person = await db.get('SELECT * FROM participants WHERE id = ? AND session_id = ?', [participantId, sessionId]);
      if (!person) throw httpError(404, 'No encontré a ese participante en este inventario.');
      let deleted = 0;
      let clearedAt = null;
      await db.transaction(async (tx) => {
        const lines = await tx.all(
          'SELECT client_id, captured_at FROM count_lines WHERE session_id = ? AND participant_id = ?',
          [sessionId, participantId],
        );
        clearedAt = nowIso();
        for (const line of lines) {
          await tx.run(
            `INSERT INTO reset_discards (session_id, client_id, discarded_at) VALUES (?, ?, ?)
             ON CONFLICT (session_id, client_id) DO NOTHING`,
            [sessionId, line.client_id, clearedAt],
          );
        }
        const result = await tx.run('DELETE FROM count_lines WHERE session_id = ? AND participant_id = ?', [sessionId, participantId]);
        deleted = Number(result.changes || 0);
        const previous = await tx.get('SELECT last_cleared_capture FROM participant_clears WHERE participant_id = ?', [participantId]);
        // Capturas guardadas en el teléfono sin señal antes de eliminar: se descartan por su hora de captura.
        let lastCapture = previous?.last_cleared_capture || null;
        for (const line of lines) {
          if (line.captured_at && (!lastCapture || String(line.captured_at) > String(lastCapture))) lastCapture = String(line.captured_at);
        }
        if (!lastCapture || lastCapture < clearedAt) lastCapture = clearedAt;
        await tx.run(
          `INSERT INTO participant_clears (participant_id, session_id, cleared_at, last_cleared_capture) VALUES (?, ?, ?, ?)
           ON CONFLICT (participant_id) DO UPDATE SET cleared_at = excluded.cleared_at, last_cleared_capture = excluded.last_cleared_capture`,
          [participantId, sessionId, clearedAt, lastCapture],
        );
        await audit(tx, {
          sessionId,
          actorType: 'admin',
          actorName: 'Administrador',
          action: 'participante.conteo_eliminar',
          entity: 'participante',
          entityId: participantId,
          detail: { mensaje: 'Conteo de participante eliminado', participante: person.name || '', capturasEliminadas: deleted },
        });
      });
      const rows = await loadParticipants(sessionId);
      const stats = participantStats(rows, await loadLines(sessionId)).find((item) => item.id === participantId);
      return { ok: true, eliminadas: deleted, clearedAt, participante: stats || mapParticipant(person) };
    },

    async setSessionStatus(id, status) {
      const row = await mustSession(id);
      if (row.status === status) return mapSession(row);
      const closedAt = status === 'closed' ? nowIso() : null;
      await db.transaction(async (tx) => {
        await tx.run('UPDATE inventory_sessions SET status = ?, closed_at = ? WHERE id = ?', [status, closedAt, id]);
        await audit(tx, {
          sessionId: id,
          actorType: 'admin',
          actorName: 'Administrador',
          action: status === 'closed' ? 'sesion.cerrar' : 'sesion.reabrir',
          entity: 'sesion',
          entityId: id,
        });
      });
      return mapSession(await mustSession(id));
    },

    async createParticipant(sessionId, { name, zones }, req) {
      await mustSession(sessionId);
      const cleanName = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      const zoneList = parseZones(zones);
      const id = crypto.randomUUID();
      const token = newToken(24);
      const created = nowIso();
      await db.transaction(async (tx) => {
        await tx.run(
          `INSERT INTO participants (id, session_id, name, token, status, zones, created_at)
           VALUES (?, ?, ?, ?, 'invited', ?, ?)`,
          [id, sessionId, cleanName, token, JSON.stringify(zoneList), created],
        );
        await audit(tx, {
          sessionId,
          actorType: 'admin',
          actorName: 'Administrador',
          action: 'participante.crear',
          entity: 'participante',
          entityId: id,
          detail: { name: cleanName, zones: zoneList },
        });
      });
      const row = await db.get('SELECT * FROM participants WHERE id = ?', [id]);
      const [withCode] = await withQr([row], req);
      return withCode;
    },

    async listParticipants(sessionId, req) {
      await mustSession(sessionId);
      const rows = await loadParticipants(sessionId);
      const lines = await loadLines(sessionId);
      const withCodes = await withQr(rows, req);
      const stats = new Map(participantStats(rows, lines).map((person) => [person.id, person]));
      return withCodes.map((person) => {
        const stat = stats.get(person.id);
        return { ...person, activeLines: stat.activeLines, articles: stat.articles, qty: stat.qty };
      });
    },

    async updateParticipant(id, { name, zones }) {
      const row = await db.get('SELECT * FROM participants WHERE id = ?', [id]);
      if (!row) throw httpError(404, 'No encontré a ese participante.');
      const cleanName = name == null ? row.name : String(name).trim().replace(/\s+/g, ' ').slice(0, 80);
      const zoneList = zones == null ? readZones(row.zones) : parseZones(zones);
      await db.transaction(async (tx) => {
        await tx.run('UPDATE participants SET name = ?, zones = ? WHERE id = ?', [cleanName, JSON.stringify(zoneList), id]);
        await audit(tx, {
          sessionId: row.session_id,
          actorType: 'admin',
          actorName: 'Administrador',
          action: 'participante.editar',
          entity: 'participante',
          entityId: id,
          detail: { before: { name: row.name, zones: readZones(row.zones) }, after: { name: cleanName, zones: zoneList } },
        });
      });
      return mapParticipant(await db.get('SELECT * FROM participants WHERE id = ?', [id]));
    },

    async setParticipantStatus(id, status) {
      const row = await db.get('SELECT * FROM participants WHERE id = ?', [id]);
      if (!row) throw httpError(404, 'No encontré a ese participante.');
      const revokedAt = status === 'revoked' ? nowIso() : null;
      const next = status === 'revoked' ? 'revoked' : (row.joined_at ? 'active' : 'invited');
      await db.transaction(async (tx) => {
        await tx.run('UPDATE participants SET status = ?, revoked_at = ? WHERE id = ?', [next, revokedAt, id]);
        await audit(tx, {
          sessionId: row.session_id,
          actorType: 'admin',
          actorName: 'Administrador',
          action: status === 'revoked' ? 'participante.anular' : 'participante.reactivar',
          entity: 'participante',
          entityId: id,
          detail: { name: row.name },
        });
      });
      return mapParticipant(await db.get('SELECT * FROM participants WHERE id = ?', [id]));
    },

    async resumen(sessionId) {
      const session = mapSession(await mustSession(sessionId));
      const participantRows = await loadParticipants(sessionId);
      const lines = await loadLines(sessionId);
      const { conflicts } = consolidate(lines, catalog().articles);
      const progress = progressOf(catalog().articles, lines, conflicts);
      const participants = participantStats(participantRows, lines).map((person) => {
        const { ...rest } = person;
        return rest;
      });
      const recent = lines
        .filter((line) => line.status === 'active')
        .slice(-8)
        .reverse()
        .map((line) => ({
          id: line.id,
          participantName: line.participantName,
          description: line.description,
          articleCode: line.articleCode,
          qty: line.qty,
          unit: line.unit,
          zone: line.zone,
          capturedAt: line.capturedAt,
          unknown: line.unknown,
          note: line.note,
          department: line.department,
          unitCost: line.unitCost,
        }));
      return { session, progress, participants, recent, updatedAt: nowIso() };
    },

    async consolidado(sessionId, { q = '', line = '', onlyConflicts = false } = {}) {
      await mustSession(sessionId);
      const lines = await loadLines(sessionId);
      const result = consolidate(lines, catalog().articles);
      const rows = result.rows.filter((row) => !row.unknown);
      const conflicts = result.conflicts.filter((conflict) => !result.rows.some((row) => row.code === conflict.code && row.unknown));
      const words = q.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/\s+/).filter(Boolean);
      let list = rows;
      if (line) list = list.filter((row) => row.line === line);
      if (onlyConflicts) list = list.filter((row) => row.conflict);
      if (words.length) {
        list = list.filter((row) => {
          const hay = `${row.code} ${row.description} ${row.line} ${row.zones.join(' ')} ${row.participants.map((p) => p.name).join(' ')}`
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
          return words.every((word) => hay.includes(word));
        });
      }
      return { total: list.length, rows: list, conflicts: conflicts.length };
    },

    async repetidos(sessionId) {
      await mustSession(sessionId);
      const lines = await loadLines(sessionId);
      const { rows, conflicts } = consolidate(lines, catalog().articles);
      return conflicts.filter((conflict) => !rows.some((row) => row.code === conflict.code && row.unknown));
    },

    async sinContar(sessionId, { q = '', line = '', limit = 200 } = {}) {
      await mustSession(sessionId);
      const lines = await loadLines(sessionId);
      let rows = uncountedArticles(catalog().articles, lines);
      if (line) rows = rows.filter((article) => article.line === line);
      const words = q.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length) {
        rows = rows.filter((article) => {
          const hay = `${article.code} ${article.description} ${article.line}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
          return words.every((word) => hay.includes(word));
        });
      }
      const total = rows.length;
      return {
        total,
        rows: rows.slice(0, limit).map((article) => ({
          code: article.code,
          description: article.description,
          line: article.line,
          unit: article.unit,
          systemQty: article.systemQty,
        })),
      };
    },

    async capturas(sessionId, { q = '' } = {}) {
      await mustSession(sessionId);
      let lines = await loadLines(sessionId);
      const words = q.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length) {
        lines = lines.filter((line) => {
          const hay = `${line.articleCode} ${line.description} ${line.zone} ${line.participantName}`
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
          return words.every((word) => hay.includes(word));
        });
      }
      return lines;
    },

    async auditoria(sessionId) {
      await mustSession(sessionId);
      const rows = await db.all(
        `SELECT id, actor_type, actor_name, action, entity, entity_id, detail, created_at
         FROM audit_log WHERE session_id = ? ORDER BY created_at DESC LIMIT 300`,
        [sessionId],
      );
      return rows.map((row) => ({
        id: row.id,
        actorType: row.actor_type,
        actorName: row.actor_name,
        action: row.action,
        entity: row.entity,
        entityId: row.entity_id,
        detail: row.detail ? JSON.parse(row.detail) : null,
        createdAt: row.created_at,
      }));
    },

    async editLine(id, { qty, zone, reason }) {
      const row = await db.get(`${LINE_SELECT} WHERE l.id = ?`, [id]);
      if (!row) throw httpError(404, 'No encontré esa captura.');
      const line = mapLine(row);
      if (line.status !== 'active') throw httpError(400, 'Esa captura está anulada. Reactívala para editarla.');
      const why = String(reason || '').trim();
      if (why.length < 3) throw httpError(400, 'Escribe el motivo del cambio (mínimo 3 letras).');
      const nextQty = round3(qty);
      if (!(nextQty > 0) || nextQty > 1e9) throw httpError(400, 'Cantidad no válida.');
      const nextZone = String(zone || line.zone).trim().replace(/\s+/g, ' ').slice(0, 80);
      if (!nextZone) throw httpError(400, 'La zona no puede quedar vacía.');
      const before = { qty: line.qty, zone: line.zone };
      await db.transaction(async (tx) => {
        await tx.run(
          `UPDATE count_lines
           SET qty = ?, zone = ?, qty_boxes = NULL, pieces_per_box = NULL,
               input_mode = CASE WHEN input_mode = 'cajas' THEN 'piezas' ELSE input_mode END,
               updated_at = ?
           WHERE id = ?`,
          [nextQty, nextZone, nowIso(), id],
        );
        await audit(tx, {
          sessionId: line.sessionId,
          actorType: 'admin',
          actorName: 'Administrador',
          action: 'captura.editar',
          entity: 'captura',
          entityId: id,
          detail: { before, after: { qty: nextQty, zone: nextZone }, reason: why, article: line.articleCode, participant: line.participantName },
        });
      });
      return mapLine(await db.get(`${LINE_SELECT} WHERE l.id = ?`, [id]));
    },

    async setLineStatus(id, status, { reason, actorType, actorId, actorName }) {
      const row = await db.get(`${LINE_SELECT} WHERE l.id = ?`, [id]);
      if (!row) throw httpError(404, 'No encontré esa captura.');
      const line = mapLine(row);
      const why = String(reason || '').trim();
      if (actorType === 'admin' && why.length < 3) throw httpError(400, 'Escribe el motivo (mínimo 3 letras).');
      if (status === 'void' && line.status === 'void') return line;
      if (status === 'active' && line.status === 'active') return line;
      const stamp = nowIso();
      await db.transaction(async (tx) => {
        if (status === 'void') {
          await tx.run(
            `UPDATE count_lines
             SET status = 'void', voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ?
             WHERE id = ?`,
            [stamp, actorName || actorType, why || 'Anulada', stamp, id],
          );
        } else {
          await tx.run(
            `UPDATE count_lines
             SET status = 'active', voided_at = NULL, voided_by = NULL, void_reason = NULL, updated_at = ?
             WHERE id = ?`,
            [stamp, id],
          );
        }
        await audit(tx, {
          sessionId: line.sessionId,
          actorType,
          actorId,
          actorName,
          action: status === 'void' ? 'captura.anular' : 'captura.reactivar',
          entity: 'captura',
          entityId: id,
          detail: { reason: why, article: line.articleCode, qty: line.qty, zone: line.zone, participant: line.participantName },
        });
      });
      return mapLine(await db.get(`${LINE_SELECT} WHERE l.id = ?`, [id]));
    },

    // Artículos registrados como "no en sistema": resumen agrupado y lista de capturas.
    async noSistema(sessionId) {
      await mustSession(sessionId);
      const lines = await loadLines(sessionId);
      const { rows } = consolidate(lines, catalog().articles);
      const resumen = rows.filter((row) => row.unknown);
      const capturas = lines
        .filter((line) => line.unknown)
        .slice()
        .reverse()
        .map((line) => ({
          id: line.id,
          participantName: line.participantName,
          articleCode: line.articleCode,
          displayCode: displayCode(line.articleCode),
          description: line.description,
          zone: line.zone,
          qty: line.qty,
          qtyBoxes: line.qtyBoxes,
          piecesPerBox: line.piecesPerBox,
          inputMode: line.inputMode,
          note: line.note,
          department: line.department,
          unitCost: line.unitCost,
          status: line.status,
          voidReason: line.voidReason,
          capturedAt: line.capturedAt,
        }));
      const activos = capturas.filter((line) => line.status === 'active');
      return {
        resumen,
        capturas,
        total: activos.length,
        articulos: resumen.length,
        piezas: round3(activos.reduce((sum, line) => sum + line.qty, 0)),
      };
    },

    async exportAltas(sessionId) {
      const session = mapSession(await mustSession(sessionId));
      const lines = await loadLines(sessionId);
      const { rows } = consolidate(lines, catalog().articles);
      return buildAltasWorkbook({ session, rows, lines });
    },

    async exportSession(sessionId) {
      const session = mapSession(await mustSession(sessionId));
      const lines = await loadLines(sessionId);
      const { rows, conflicts } = consolidate(lines, catalog().articles);
      const uncounted = uncountedArticles(catalog().articles, lines);
      return buildWorkbook({ session, rows, lines, conflicts, uncounted });
    },

    catalogMeta() {
      const current = catalog();
      return {
        version: current.version,
        articulos: current.articles.length,
        equivalencias: current.equivalences,
        lineas: current.index.lines,
      };
    },

    async catalogInfo() {
      const meta = this.catalogMeta();
      const source = await db.get('SELECT meta_value FROM app_meta WHERE key = ?', ['catalog_source']);
      const seedVersion = await db.get('SELECT meta_value FROM app_meta WHERE key = ?', ['seed_version']);
      return {
        ...meta,
        origen: source?.meta_value || 'seed',
        seedVersion: seedVersion?.meta_value || '',
      };
    },

    async auditCatalogReload(result) {
      await audit(db, {
        sessionId: null,
        actorType: 'admin',
        actorName: 'Administrador',
        action: 'catalogo.incluido',
        entity: 'catalogo',
        detail: { antes: result.antes, articulos: result.articulos, equivalencias: result.equivalencias, semilla: result.seedVersion },
      });
    },

    async importCatalog(filename, buffer) {
      const parsed = validateCatalog(await parseCatalogBuffer(filename, buffer));
      const before = catalog().articles.length;
      const antesEquiv = catalog().equivalences;
      // Si el archivo no trae presentaciones de caja, se conservan las que ya estaban
      // (solo las de artículos que siguen en el catálogo nuevo).
      let equivalences = parsed.equivalences;
      let equivalenciasConservadas = false;
      if (!equivalences.length && antesEquiv > 0) {
        const codes = new Set(parsed.articles.map((article) => article.code));
        equivalences = catalog().articles.flatMap((article) => (article.equivalences || [])
          .filter(() => codes.has(article.code))
          .map((item) => ({
            articleCode: article.code,
            barcode: item.barcode,
            qty: item.qty,
            packageName: item.packageName || '',
            packageUnit: item.packageUnit || '',
          })));
        equivalenciasConservadas = equivalences.length > 0;
      }
      await writeCatalog(db, { articles: parsed.articles, equivalences });
      await markCatalogManual(db);
      await reloadCatalog();
      const hojas = parsed.hojas || [];
      await audit(db, {
        sessionId: null,
        actorType: 'admin',
        actorName: 'Administrador',
        action: 'catalogo.reemplazar',
        entity: 'catalogo',
        detail: {
          antes: before,
          articulos: catalog().articles.length,
          equivalencias: catalog().equivalences,
          archivo: filename,
          columnasIgnoradas: parsed.ignoredColumns,
        },
      });
      return {
        ok: true,
        archivo: filename,
        antes: before,
        articulos: catalog().articles.length,
        equivalencias: catalog().equivalences,
        equivalenciasConservadas,
        hojas: hojas.map((hoja) => ({
          nombre: hoja.nombre,
          filaEncabezado: hoja.filaEncabezado,
          columnas: hoja.columnas,
          detectadas: hoja.detectadas,
        })),
        version: catalog().version,
        actualizado: catalog().version,
        columnasIgnoradas: parsed.ignoredColumns,
      };
    },

    async participantContext(token, { allowClosed = true, allowRevoked = false, requireJoined = false } = {}) {
      if (!token || token.length < 20) throw httpError(404, 'Este enlace no es válido.');
      const row = await db.get('SELECT * FROM participants WHERE token = ?', [token]);
      if (!row) throw httpError(404, 'Este enlace no es válido.');
      const sessionRow = await db.get(
        'SELECT id, name, session_date, status, created_at, closed_at, count_epoch, reset_at FROM inventory_sessions WHERE id = ?',
        [row.session_id],
      );
      if (!sessionRow) throw httpError(404, 'Este enlace no es válido.');
      if (row.status === 'revoked' && !allowRevoked) {
        throw httpError(403, 'Este enlace fue cancelado. Pide otro al administrador.', 'revoked');
      }
      if (sessionRow.status === 'closed' && !allowClosed) {
        throw httpError(403, 'Este inventario ya está cerrado.', 'closed');
      }
      if (requireJoined && row.status !== 'active') {
        throw httpError(403, 'Escribe tu nombre para empezar.', 'needs-name');
      }
      return { participant: mapParticipant(row), session: mapSession(sessionRow), tokenRow: row };
    },

    async touch(participantId) {
      await db.run('UPDATE participants SET last_seen_at = ? WHERE id = ?', [nowIso(), participantId]);
    },

    async join(token, name) {
      const ctx = await this.participantContext(token, { allowClosed: false });
      const clean = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      if (clean.length < 2) throw httpError(400, 'Escribe tu nombre (mínimo 2 letras).');
      const stamp = nowIso();
      await db.transaction(async (tx) => {
        await tx.run(
          `UPDATE participants
           SET name = ?, status = 'active', joined_at = COALESCE(joined_at, ?), last_seen_at = ?
           WHERE id = ?`,
          [clean, stamp, stamp, ctx.participant.id],
        );
        await audit(tx, {
          sessionId: ctx.session.id,
          actorType: 'participant',
          actorId: ctx.participant.id,
          actorName: clean,
          action: 'participante.entrar',
          entity: 'participante',
          entityId: ctx.participant.id,
        });
      });
      return this.bootstrap(token);
    },

    async bootstrap(token) {
      const ctx = await this.participantContext(token, { allowClosed: true });
      await this.touch(ctx.participant.id);
      const lines = (await loadLines(ctx.session.id))
        .filter((line) => line.participantId === ctx.participant.id)
        .map((line) => ({
          clientId: line.clientId,
          articleCode: line.articleCode,
          description: line.description,
          lineName: line.lineName,
          unit: line.unit,
          zone: line.zone,
          qty: line.qty,
          qtyBoxes: line.qtyBoxes,
          piecesPerBox: line.piecesPerBox,
          inputMode: line.inputMode,
          unknown: line.unknown,
          note: line.note,
          department: line.department,
          unitCost: line.unitCost,
          status: line.status,
          capturedAt: line.capturedAt,
          voidReason: line.voidReason,
        }));
      const clearRow = await db.get('SELECT cleared_at, last_cleared_capture FROM participant_clears WHERE participant_id = ?', [ctx.participant.id]);
      return {
        participant: ctx.participant,
        participantClearedAt: clearRow?.cleared_at || null,
        participantClearedCapture: clearRow ? String(clearRow.last_cleared_capture || clearRow.cleared_at) : null,
        session: {
          id: ctx.session.id,
          name: ctx.session.name,
          date: ctx.session.date,
          status: ctx.session.status,
          epoch: Number(ctx.session.epoch || 0),
          resetAt: ctx.session.resetAt || null,
        },
        catalogVersion: catalog().version,
        lines,
      };
    },

    // Conteos ya registrados en el inventario activo, por artículo (solo cantidades, sin costos).
    // total = todas las personas; mio = este participante. Solo capturas activas.
    async participantCounts(token, code = '') {
      const ctx = await this.participantContext(token, { allowClosed: true });
      const rows = await db.all(
        `SELECT article_code AS code, SUM(qty) AS total,
                SUM(CASE WHEN participant_id = ? THEN qty ELSE 0 END) AS mio
         FROM count_lines WHERE session_id = ? AND status = 'active'
         GROUP BY article_code`,
        [ctx.participant.id, ctx.session.id],
      );
      const conteos = {};
      for (const row of rows) {
        const total = round3(Number(row.total) || 0);
        if (!total) continue;
        conteos[row.code] = { total, mio: round3(Number(row.mio) || 0) };
      }
      const result = { ok: true, conteos, actualizado: nowIso() };
      const wanted = String(code || '').trim();
      if (wanted) {
        const current = catalog();
        const strip = (value) => String(value || '').replace(/^0+/, '');
        let article = current.index.byCode.get(wanted) || current.index.byBarcode.get(wanted)?.article
          || current.index.byCode.get(strip(wanted)) || current.index.byBarcode.get(strip(wanted))?.article;
        const articleCode = article ? article.code : wanted;
        const hit = conteos[articleCode] || { total: 0, mio: 0 };
        result.codigo = articleCode;
        result.total_contado = hit.total;
        result.mi_conteo = hit.mio;
      }
      return result;
    },

    async participantCatalog(token) {
      await this.participantContext(token, { allowClosed: true });
      const current = catalog();
      return {
        version: current.version,
        articulos: current.articles.map(toPublicArticle),
        lineas: current.index.lines,
      };
    },

    async sync(token, inputs) {
      const ctx = await this.participantContext(token, { allowClosed: false, requireJoined: true });
      if (!Array.isArray(inputs) || inputs.length === 0) throw httpError(400, 'No hay capturas para enviar.');
      if (inputs.length > 100) throw httpError(400, 'Envía máximo 100 capturas a la vez.');
      const accepted = [];
      const rejected = [];
      const discardedIds = [];
      const seen = new Set();
      const clearRow = await db.get('SELECT cleared_at, last_cleared_capture FROM participant_clears WHERE participant_id = ?', [ctx.participant.id]);
      const participantClear = new Map(clearRow ? [[ctx.participant.id, clearRow]] : []);
      for (const input of inputs) {
        const clientId = String(input?.clientId || input?.client_id || '').trim();
        if (seen.has(clientId)) {
          accepted.push(clientId);
          continue;
        }
        seen.add(clientId);
        try {
          const prepared = prepareLine(input);
          const currentEpoch = Number(ctx.session.epoch || 0);
          const discarded = await db.get(
            'SELECT client_id FROM reset_discards WHERE session_id = ? AND client_id = ?',
            [ctx.session.id, prepared.clientId],
          );
          if (currentEpoch > 0 || discarded) {
            const rawEpoch = input?.epoch ?? input?.epoca;
            const itemEpoch = rawEpoch === undefined || rawEpoch === null || rawEpoch === '' ? null : Number(rawEpoch);
            let stale = Boolean(discarded);
            if (!stale && itemEpoch !== null && Number.isFinite(itemEpoch) && itemEpoch < currentEpoch) {
              // Época anterior: se descarta, salvo que se haya capturado DESPUÉS del reinicio
              // (teléfono sin señal que siguió contando sin enterarse del reinicio).
              stale = !capturedAfterReset(input, ctx.session.resetAt);
            } else if (!stale && (itemEpoch === null || !Number.isFinite(itemEpoch)) && ctx.session.resetAt) {
              // Sin época (teléfono con versión anterior): solo cuenta la hora en que se capturó.
              stale = !capturedAfterReset(input, ctx.session.resetAt);
            }
            if (stale) {
              discardedIds.push(prepared.clientId);
              rejected.push({ clientId: prepared.clientId, error: RESET_MESSAGE, code: 'reiniciado' });
              continue;
            }
          }
          // Conteo de este participante eliminado por el administrador: lo capturado antes ya no se sube.
          const cleared = participantClear.get(ctx.participant.id);
          if (cleared && prepared.capturedAt <= String(cleared.last_cleared_capture || cleared.cleared_at)) {
            discardedIds.push(prepared.clientId);
            rejected.push({ clientId: prepared.clientId, error: CLEARED_MESSAGE, code: 'reiniciado' });
            continue;
          }
          const existing = await db.get(
            'SELECT id FROM count_lines WHERE participant_id = ? AND client_id = ?',
            [ctx.participant.id, prepared.clientId],
          );
          if (existing) {
            accepted.push(prepared.clientId);
            continue;
          }
          const id = crypto.randomUUID();
          const stamp = nowIso();
          await db.transaction(async (tx) => {
            await tx.run(
              `INSERT INTO count_lines (
                 id, client_id, session_id, participant_id, article_code, description, line_name, unit,
                 zone, qty, qty_boxes, pieces_per_box, input_mode, unknown_item, note, department, unit_cost, status,
                 captured_at, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
              [
                id,
                prepared.clientId,
                ctx.session.id,
                ctx.participant.id,
                prepared.articleCode,
                prepared.description,
                prepared.lineName,
                prepared.unit,
                prepared.zone,
                prepared.qty,
                prepared.qtyBoxes,
                prepared.piecesPerBox,
                prepared.inputMode,
                prepared.unknown ? 1 : 0,
                prepared.note || '',
                prepared.department || '',
                prepared.unitCost ?? null,
                prepared.capturedAt,
                stamp,
                stamp,
              ],
            );
            await audit(tx, {
              sessionId: ctx.session.id,
              actorType: 'participant',
              actorId: ctx.participant.id,
              actorName: ctx.participant.name,
              action: 'captura.crear',
              entity: 'captura',
              entityId: id,
              detail: {
                clientId: prepared.clientId,
                article: prepared.articleCode,
                qty: prepared.qty,
                zone: prepared.zone,
                mode: prepared.inputMode,
              },
            });
          });
          accepted.push(prepared.clientId);
        } catch (error) {
          if (error.status) rejected.push({ clientId, error: error.message });
          else throw error;
        }
      }
      await this.touch(ctx.participant.id);
      const lines = (await loadLines(ctx.session.id))
        .filter((line) => line.participantId === ctx.participant.id)
        .map((line) => ({
          clientId: line.clientId,
          articleCode: line.articleCode,
          description: line.description,
          lineName: line.lineName,
          unit: line.unit,
          zone: line.zone,
          qty: line.qty,
          qtyBoxes: line.qtyBoxes,
          piecesPerBox: line.piecesPerBox,
          inputMode: line.inputMode,
          unknown: line.unknown,
          note: line.note,
          department: line.department,
          unitCost: line.unitCost,
          status: line.status,
          capturedAt: line.capturedAt,
          voidReason: line.voidReason,
        }));
      return {
        accepted, rejected, discarded: discardedIds, epoch: Number(ctx.session.epoch || 0), resetAt: ctx.session.resetAt || null, lines,
        participantClearedAt: clearRow?.cleared_at || null,
        participantClearedCapture: clearRow ? String(clearRow.last_cleared_capture || clearRow.cleared_at) : null,
      };
    },

    async voidOwnLine(token, clientId, reason) {
      const ctx = await this.participantContext(token, { allowClosed: false, requireJoined: true });
      const row = await db.get(
        `${LINE_SELECT} WHERE l.participant_id = ? AND l.client_id = ?`,
        [ctx.participant.id, clientId],
      );
      if (!row) throw httpError(404, 'No encontré esa captura.');
      return this.setLineStatus(row.id, 'void', {
        reason: String(reason || 'Anulada por quien contó').trim(),
        actorType: 'participant',
        actorId: ctx.participant.id,
        actorName: ctx.participant.name,
      });
    },
  };
}
