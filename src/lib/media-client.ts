// Browser helpers for photos kept on the Asiko server (lib/media).

// A photo made smaller before upload: longest side at most `max` px, JPEG.
export async function shrinkImage(file: Blob, max = 1600, quality = 0.88) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', quality);
}
export async function uploadMedia(body: { kind: 'product' | 'background'; product?: string; name?: string; look?: string; image: string }) {
  const response = await fetch('/api/media', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.message ?? 'Foto belum tersimpan. Coba lagi.'), { code: data.code });
  return data;
}

type Stored = { id: string; productId?: string; kind?: string; target?: string; name?: string; file?: File };
function readAll(name: string, store: string) {
  return new Promise<{ items: Stored[]; remove: (ids: string[]) => Promise<void> }>(resolve => {
    try {
      const open = indexedDB.open(name, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(store, { keyPath: 'id' });
      open.onerror = () => resolve({ items: [], remove: async () => undefined });
      open.onsuccess = () => {
        const db = open.result;
        const request = db.transaction(store, 'readonly').objectStore(store).getAll();
        request.onsuccess = () => resolve({ items: request.result as Stored[], remove: ids => new Promise(done => {
          const tx = db.transaction(store, 'readwrite'); ids.forEach(id => tx.objectStore(store).delete(id)); tx.oncomplete = () => { db.close(); done(); }; tx.onerror = () => { db.close(); done(); };
        }) });
        request.onerror = () => { db.close(); resolve({ items: [], remove: async () => undefined }); };
      };
    } catch { resolve({ items: [], remove: async () => undefined }); }
  });
}
// Photos saved in this browser by older versions of Asiko move to the server once, then leave the browser.
export async function moveBrowserPhotos() {
  let moved = 0;
  const references = await readAll('asko-product-references', 'files');
  const media = await readAll('asko-private-media', 'assets');
  const done: { refs: string[]; media: string[] } = { refs: [], media: [] };
  for (const item of references.items) {
    if (!item.productId || !item.file) continue;
    try { await uploadMedia({ kind: 'product', product: item.productId, name: item.name, image: await shrinkImage(item.file) }); moved++; done.refs.push(item.id); }
    catch (error) { if ((error as { code?: string }).code === 'limit' || (error as { code?: string }).code === 'product') done.refs.push(item.id); }
  }
  for (const item of media.items) {
    if (!item.file || (item.kind !== 'product' && item.kind !== 'background')) continue;
    try {
      await uploadMedia(item.kind === 'product' ? { kind: 'product', product: item.target, name: item.file.name, image: await shrinkImage(item.file) } : { kind: 'background', name: item.file.name, image: await shrinkImage(item.file) });
      moved++; done.media.push(item.id);
    } catch (error) { if (['limit', 'product'].includes((error as { code?: string }).code ?? '')) done.media.push(item.id); }
  }
  await references.remove(done.refs); await media.remove(done.media);
  return moved;
}
