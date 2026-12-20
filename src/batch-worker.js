import { JoyfulnestGeoResolver } from './resolver.js';
const resolver = new JoyfulnestGeoResolver();
const jobs = new Map();
self.addEventListener('message', async (event) => {
  const message = event.data;
  if (message?.type === 'cancel') { jobs.get(message.id)?.abort(); return; }
  if (message?.type !== 'resolveBatch' || !message.id) return;
  const controller = new AbortController(); jobs.set(message.id, controller);
  try {
    const results = await resolver.resolveBatch(message.locations, {
      concurrency: message.concurrency ?? 8,
      signal: controller.signal,
      onProgress: (progress) => self.postMessage({ type: 'progress', id: message.id, progress }),
    });
    self.postMessage({ type: 'result', id: message.id, results, bytesDownloaded: resolver.bytesDownloaded });
  } catch (error) {
    self.postMessage({ type: 'error', id: message.id, name: error.name, message: error.message });
  } finally { jobs.delete(message.id); }
});
