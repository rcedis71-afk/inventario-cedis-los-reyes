import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorage, createOfflineQueue, summarize } from '../public/js/offline-queue.js';

test('la cola guarda conteos sin señal y no los duplica', async () => {
  const queue = createOfflineQueue(createMemoryStorage(), 'ana');
  await queue.enqueue({ clientId: 'abc12345', articleCode: '7501', qty: 2, zone: 'Pasillo 1', sync: 'pending' });
  await queue.enqueue({ clientId: 'abc12346', articleCode: '7502', qty: 1, zone: 'Pasillo 1' });
  await queue.enqueue({ clientId: 'abc12345', articleCode: '7501', qty: 5, zone: 'Pasillo 1' });
  const pending = await queue.pending();
  assert.equal(pending.length, 2);
  assert.equal(pending.find((item) => item.clientId === 'abc12345').qty, 5);
  assert.deepEqual(summarize(await queue.list()), { pending: 2, error: 0, synced: 0, total: 2 });
  await queue.markSynced(['abc12345']);
  await queue.markRejected([{ clientId: 'abc12346', error: 'Sin inventario' }]);
  const after = await queue.list();
  assert.equal(after.find((item) => item.clientId === 'abc12345').sync, 'synced');
  assert.equal(after.find((item) => item.clientId === 'abc12346').sync, 'error');
  await queue.enqueue({ clientId: 'abc12345', qty: 9, zone: 'Otra' });
  assert.equal((await queue.list()).find((item) => item.clientId === 'abc12345').qty, 5);
  await queue.mergeServer([{ clientId: 'abc12345', qty: 5, status: 'void', zone: 'Pasillo 1' }]);
  assert.equal((await queue.list()).find((item) => item.clientId === 'abc12345').status, 'void');
});
