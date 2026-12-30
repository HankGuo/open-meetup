import { openDB, type DBSchema } from 'idb';

const DB_NAME = 'open-meetup';
const DB_VERSION = 1;
const STORE_TEMPLATES = 'templates';
const MAX_TEMPLATES = 12;
const MAX_TOTAL_BYTES = 160 * 1024 * 1024;

export interface StoredTemplate {
  id: string;
  name: string;
  pageCount: number;
  assetCount: number;
  sizeBytes: number;
  savedAt: number;
  zip: Blob;
}

interface MeetupTemplateDB extends DBSchema {
  templates: {
    key: string;
    value: StoredTemplate;
    indexes: { savedAt: number };
  };
}

function openDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  return openDB<MeetupTemplateDB>(DB_NAME, DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE_TEMPLATES)) {
        db.createObjectStore(STORE_TEMPLATES, { keyPath: 'id' }).createIndex('savedAt', 'savedAt');
      }
    },
  });
}

export async function listTemplates(): Promise<StoredTemplate[]> {
  let db: Awaited<ReturnType<typeof openDb>> | undefined;
  try {
    db = await openDb();
    const all = await db.getAll(STORE_TEMPLATES);
    return all.sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    throw new Error('模板库读取失败，请检查浏览器存储权限');
  } finally {
    db?.close();
  }
}

export async function saveTemplate(input: {
  name: string;
  pageCount: number;
  assetCount: number;
  zip: Blob;
}): Promise<StoredTemplate | null> {
  if (input.zip.size > MAX_TOTAL_BYTES) return null;
  let db: Awaited<ReturnType<typeof openDb>> | undefined;
  try {
    db = await openDb();
    const record: StoredTemplate = {
      id:
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      name: input.name,
      pageCount: input.pageCount,
      assetCount: input.assetCount,
      sizeBytes: input.zip.size,
      savedAt: Date.now(),
      zip: input.zip,
    };
    const tx = db.transaction(STORE_TEMPLATES, 'readwrite');
    const existing = await tx.store.getAll();
    const newestSavedAt = existing.reduce((latest, item) => Math.max(latest, item.savedAt), 0);
    record.savedAt = Math.max(record.savedAt, newestSavedAt + 1);
    const keep = existing.filter((item) => item.id !== record.id).sort((a, b) => b.savedAt - a.savedAt);
    let totalBytes = record.sizeBytes;
    const survivors: StoredTemplate[] = [];
    for (const item of keep) {
      if (survivors.length >= MAX_TEMPLATES - 1 || totalBytes + item.sizeBytes > MAX_TOTAL_BYTES) {
        break;
      }
      survivors.push(item);
      totalBytes += item.sizeBytes;
    }
    const retained = new Set(survivors.map((item) => item.id));
    await Promise.all(keep.filter((item) => !retained.has(item.id)).map((item) => tx.store.delete(item.id)));
    await tx.store.put(record);
    await tx.done;
    return record;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function deleteTemplate(id: string): Promise<void> {
  let db: Awaited<ReturnType<typeof openDb>> | undefined;
  try {
    db = await openDb();
    await db.delete(STORE_TEMPLATES, id);
  } catch {
    throw new Error('模板删除失败，请检查浏览器存储权限');
  } finally {
    db?.close();
  }
}

export function downloadStoredTemplate(template: StoredTemplate): void {
  const objectUrl = URL.createObjectURL(template.zip);
  const link = document.createElement('a');
  const timestamp = new Date(template.savedAt).toISOString().replace(/[:.]/g, '-');
  link.href = objectUrl;
  link.download = `open-meetup-${template.name || 'layout'}-${timestamp}.zip`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}
