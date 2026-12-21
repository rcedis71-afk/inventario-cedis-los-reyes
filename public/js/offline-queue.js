/** Cola local de capturas. El almacenamiento puede ser IndexedDB o memoria (pruebas). */

export function createMemoryStorage() {
  const data = new Map();
  return {
    async get(key) {
      if (!data.has(key)) return null;
      return JSON.parse(JSON.stringify(data.get(key)));
    },
    async set(key, value) {
      data.set(key, JSON.parse(JSON.stringify(value)));
    },
  };
}

export function summarize(items) {
  const list = items || [];
  return {
    pending: list.filter((item) => item.sync === 'pending').length,
    error: list.filter((item) => item.sync === 'error').length,
    synced: list.filter((item) => item.sync === 'synced').length,
    total: list.length,
  };
}

export function createOfflineQueue(storage, key = 'inv_queue_v1') {
  async function read() {
    const raw = await storage.get(key);
    if (!raw) return { items: [] };
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!data || !Array.isArray(data.items)) return { items: [] };
    return data;
  }
  async function write(data) {
    await storage.set(key, data);
  }

  return {
    async list() {
      return (await read()).items;
    },
    async pending() {
      return (await read()).items.filter((item) => item.sync !== 'synced');
    },
    async enqueue(item) {
      const data = await read();
      const index = data.items.findIndex((row) => row.clientId === item.clientId);
      if (index >= 0) {
        if (data.items[index].sync === 'synced') return data.items[index];
        data.items[index] = { ...data.items[index], ...item, sync: 'pending', error: null };
      } else {
        data.items.push({ ...item, sync: 'pending', error: null });
      }
      await write(data);
      return data.items.find((row) => row.clientId === item.clientId);
    },
    async markSynced(ids) {
      const wanted = new Set(ids || []);
      const data = await read();
      for (const item of data.items) {
        if (wanted.has(item.clientId)) {
          item.sync = 'synced';
          item.error = null;
        }
      }
      await write(data);
    },
    async markRejected(entries) {
      const data = await read();
      for (const entry of entries || []) {
        const item = data.items.find((row) => row.clientId === entry.clientId);
        if (item && item.sync !== 'synced') {
          item.sync = 'error';
          item.error = entry.error || 'No se pudo enviar';
        }
      }
      await write(data);
    },
    // Quita de la cola las capturas que el servidor descartó por un reinicio (enviadas o no).
    async dropDiscarded(ids) {
      const wanted = new Set(ids || []);
      const data = await read();
      const before = data.items.length;
      data.items = data.items.filter((item) => !wanted.has(item.clientId));
      await write(data);
      return before - data.items.length;
    },
    // Tras un reinicio: quita las capturas que ya estaban en el inventario y las pendientes de una época anterior.
    // Las pendientes capturadas DESPUÉS del reinicio (sin señal) se conservan y el servidor decide.
    async applyReset(epoch, resetAt) {
      const data = await read();
      const before = data.items.length;
      data.items = data.items.filter((item) => {
        if (item.sync === 'synced') return false;
        const itemEpoch = item.epoch === undefined || item.epoch === null ? 0 : Number(item.epoch);
        if (itemEpoch >= epoch) return true;
        return Boolean(resetAt && item.capturedAt && String(item.capturedAt) >= String(resetAt));
      });
      await write(data);
      return before - data.items.length;
    },
    // Tras eliminar el conteo de este participante: quita del teléfono lo ya enviado antes de la eliminación
    // y lo pendiente capturado antes de ella. Lo capturado después se conserva.
    async applyParticipantClear(clearedAt, clearedCapture) {
      if (!clearedAt) return 0;
      const limit = String(clearedCapture || clearedAt);
      const data = await read();
      const before = data.items.length;
      data.items = data.items.filter((item) => {
        const captured = item.capturedAt ? String(item.capturedAt) : '';
        if (item.sync === 'synced') return Boolean(captured && captured > limit);
        return Boolean(captured && captured > limit);
      });
      await write(data);
      return before - data.items.length;
    },
    async remove(clientId) {
      const data = await read();
      data.items = data.items.filter((item) => item.clientId !== clientId);
      await write(data);
    },
    async mergeServer(lines) {
      const data = await read();
      for (const line of lines || []) {
        const index = data.items.findIndex((row) => row.clientId === line.clientId);
        if (index < 0) data.items.push({ ...line, sync: 'synced', error: null });
        else if (data.items[index].sync === 'synced') {
          data.items[index] = { ...data.items[index], ...line, sync: 'synced', error: null };
        }
      }
      await write(data);
    },
  };
}
