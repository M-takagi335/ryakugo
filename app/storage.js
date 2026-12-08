const db = new Promise((resolve, reject) => {
  try {
    const request = indexedDB.open('ryakugo-history', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('cards', { keyPath: ['condition', 'index'] });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  } catch (error) { reject(error); }
});
db.catch(() => {});

async function operation(mode, run) {
  const database = await db;
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('cards', mode);
    const request = run(transaction.objectStore('cards'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}
const range = condition => IDBKeyRange.bound([condition, 0], [condition, Infinity]);
export const getHistory = condition => operation('readonly', store => store.getAll(range(condition)));
export const addCard = (condition, index, card) =>
  operation('readwrite', store => store.add({ ...card, condition, index }));
export const clearHistory = condition => operation('readwrite', store => store.delete(range(condition)));
