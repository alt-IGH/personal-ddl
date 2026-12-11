const DB_NAME = 'ddl-personal-v1';
export async function openStorage() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onsuccess = () => {
      const db = request.result;
      resolve({
        read: () => new Promise((res, rej) => {
          const tx = db.transaction('state', 'readonly'), req = tx.objectStore('state').get('main');
          req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error);
        }),
        write: state => new Promise((res, rej) => {
          const tx = db.transaction('state', 'readwrite');
          tx.objectStore('state').put(structuredClone(state), 'main');
          tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
        })
      });
    };
    request.onerror = () => reject(request.error);
  });
}
export function memoryStorage() {
  let value;
  return { read: async () => structuredClone(value), write: async state => { value = structuredClone(state); } };
}
