import { createCipheriv, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// Seeds the encrypted production workspace row the slot/lease guards read.
// Since PR #59 a missing workspace row is "unreadable" and queues fail
// closed (defer/park), so legacy queue tests must seed a real workspace
// like production always has before any job is enqueued.
export function seedWorkspaceRow(draftIds: string[] = [], extra: Record<string, unknown> = {}) {
  const profile = { name: 'Studio', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' };
  const data = {
    profile,
    profiles: [{ ...profile, id: 'main' }],
    activeProfileId: 'main',
    drafts: draftIds.map((id, index) => ({
      id, caption: 'Caption uji #Kuliner',
      scheduledAt: new Date(Date.now() + (index + 1) * 3_600_000).toISOString(),
      brief: { title: 'Kopi', persona: 'SELLER', goal: 'Memperkenalkan', audience: 'Pembeli', tone: 'Tenang',
        duration: '10', restrictions: '-', cadence: 'Mingguan', cta: 'Keranjang kuning' },
    })),
    ...extra,
  };
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL)');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex'), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    db.prepare('INSERT OR REPLACE INTO workspace VALUES (1,1,?)')
      .run(Buffer.concat([iv, cipher.getAuthTag(), body]));
  } finally { db.close(); }
}
