const DB_NAME = 'joyfulnest-geo-v1';
const STORE = 'lookups';

export class LocalCache {
  constructor({ persistent = true } = {}) {
    this.memory = new Map();
    this.persistent = persistent;
    this.dbPromise = null;
  }
  key(lat, lon, version) { return `${version}:${lat.toFixed(5)}:${lon.toFixed(5)}`; }
  async db() {
    if (!this.persistent || !globalThis.indexedDB) return null;
    if (!this.dbPromise) this.dbPromise = new Promise((resolve) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    });
    return this.dbPromise;
  }
  async get(key) {
    if (this.memory.has(key)) return { value: this.memory.get(key), hit: 'memory' };
    const db = await this.db();
    if (!db) return { value: null, hit: 'miss' };
    return new Promise((resolve) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      request.onsuccess = () => {
        if (request.result) this.memory.set(key, request.result);
        resolve({ value: request.result ?? null, hit: request.result ? 'indexeddb' : 'miss' });
      };
      request.onerror = () => resolve({ value: null, hit: 'miss' });
    });
  }
  async set(key, value) {
    this.memory.set(key, value);
    const db = await this.db();
    if (!db) return;
    await new Promise((resolve) => {
      const request = db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key);
      request.onsuccess = request.onerror = () => resolve();
    });
  }
}
