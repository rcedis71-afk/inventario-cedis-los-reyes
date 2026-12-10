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
