// Restablecer la contraseña de administrador una sola vez, con la variable
// RESET_ADMIN_PASSWORD_TOKEN. Sirve cuando el administrador olvidó su contraseña.
// Solo borra la contraseña guardada y cierra las sesiones de administrador;
// no toca inventarios, capturas, participantes ni catálogo.

async function getMeta(db, key) {
  const row = await db.get('SELECT meta_value FROM app_meta WHERE key = ?', [key]);
  return row?.meta_value ?? null;
}

/**
 * Si `token` viene con valor, es distinto del último usado y no hay ADMIN_PASSWORD,
 * borra `admin_password_hash`, borra todas las sesiones de administrador y guarda
 * el token en `last_password_reset_token`. Con el mismo token, los siguientes
 * arranques no hacen nada, así que la contraseña nueva que cree el administrador se conserva.
 */
export async function applyAdminPasswordReset(db, { token, envPasswordSet, log = console } = {}) {
  const wanted = String(token ?? '').trim();
  if (!wanted) return { action: 'sin-token' };
  if (envPasswordSet) {
    log.log?.('[admin] RESET_ADMIN_PASSWORD_TOKEN ignorado: la contraseña está definida en el servidor (ADMIN_PASSWORD).');
    return { action: 'ignorado', reason: 'env' };
  }
  let result = null;
  await db.transaction(async (tx) => {
    const last = await getMeta(tx, 'last_password_reset_token');
    if (last === wanted) {
      result = { action: 'ya-aplicado' };
      return;
    }
    const had = await tx.run("DELETE FROM app_meta WHERE key = 'admin_password_hash'");
    const sessions = await tx.run('DELETE FROM admin_sessions');
    await tx.run(
      `INSERT INTO app_meta (key, meta_value) VALUES ('last_password_reset_token', ?)
       ON CONFLICT(key) DO UPDATE SET meta_value = excluded.meta_value`,
      [wanted],
    );
    result = {
      action: 'restablecido',
      teniaContrasena: Number(had?.changes || 0) > 0,
      sesionesCerradas: Number(sessions?.changes || 0),
    };
  });
  if (result.action === 'restablecido') {
    log.log?.(`[admin] Contraseña de administrador restablecida (token ${wanted}). Contraseña borrada: ${result.teniaContrasena ? 'sí' : 'no'}; sesiones de administrador cerradas: ${result.sesionesCerradas}. El administrador puede crear una nueva en la pantalla de inicio.`);
  }
  return result;
}
