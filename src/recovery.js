// Recuperación de la contraseña de administrador con pregunta secreta
// o código de recuperación. Solo se guardan hashes (scrypt) de la respuesta y del código.

import crypto from 'node:crypto';
import { hashPassword, verifyPasswordHash } from './service.js';

export const RECOVERY_KEYS = {
  question: 'admin_recovery_question',
  answer: 'admin_recovery_answer_hash',
  code: 'admin_recovery_code_hash',
};

export const PRESET_QUESTIONS = [
  '¿Cuál es el modelo de tu camioneta?',
  '¿Cómo se llama tu primera sucursal?',
  '¿En qué ciudad naciste?',
];

export async function getMeta(db, key) {
  const row = await db.get('SELECT meta_value FROM app_meta WHERE key = ?', [key]);
  return row?.meta_value ?? null;
}

export async function setMeta(db, key, value) {
  await db.run(
    `INSERT INTO app_meta (key, meta_value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET meta_value = excluded.meta_value`,
    [key, value],
  );
}

/** Normaliza la respuesta: sin acentos, minúsculas, espacios colapsados. */
export function normalizeAnswer(answer) {
  return String(answer ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin I, O, 0, 1 para no confundir

export function generateRecoveryCode() {
  const pick = () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  const block = () => Array.from({ length: 4 }, pick).join('');
  return `SM-${block()}-${block()}`;
}

/** Normaliza el código: mayúsculas, sin espacios ni guiones; acepta escribirlo sin "SM". */
export function normalizeCode(code) {
  let text = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (text.startsWith('SM')) text = text.slice(2);
  return text;
}

export async function hashAnswer(answer) {
  return hashPassword(normalizeAnswer(answer));
}

export async function hashCode(code) {
  return hashPassword(normalizeCode(code));
}

export async function answerMatches(answer, stored) {
  if (!stored) return false;
  const normalized = normalizeAnswer(answer);
  if (!normalized) return false;
  return verifyPasswordHash(normalized, stored);
}

export async function codeMatches(code, stored) {
  if (!stored) return false;
  const normalized = normalizeCode(code);
  if (normalized.length < 6) return false;
  return verifyPasswordHash(normalized, stored);
}

export async function recoveryStatus(db) {
  const question = await getMeta(db, RECOVERY_KEYS.question);
  const answer = await getMeta(db, RECOVERY_KEYS.answer);
  const code = await getMeta(db, RECOVERY_KEYS.code);
  return {
    pregunta: question && answer ? question : null,
    tienePregunta: Boolean(question && answer),
    tieneCodigo: Boolean(code),
  };
}
