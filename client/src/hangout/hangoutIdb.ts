import type {
  HangoutTranscriptEntry,
  LocalAiCredential,
  LocalPromptOverride,
  PendingHangoutIntent,
} from './types';

export const HANGOUT_DB_NAME = 'las-flores-ai-hangout';
export const HANGOUT_DB_VERSION = 2;

let monotonicSeq = 0;

function nextSeq(): number {
  monotonicSeq += 1;
  return monotonicSeq;
}
const STORES = {
  credentials: 'credentials',
  prompts: 'prompts',
  transcripts: 'transcripts',
  pendingIntents: 'pending_intents',
} as const;

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Browser-only IndexedDB store for player AI keys, custom prompt overrides,
 * and local hangout transcripts. Never sends keys or prompts to the server.
 */
export class HangoutIdbStore {
  private readonly idbFactory: IDBFactory | undefined;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(idbFactory?: IDBFactory) {
    this.idbFactory = idbFactory ?? (typeof indexedDB !== 'undefined' ? indexedDB : undefined);
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    if (!this.idbFactory) {
      return Promise.reject(new Error('IndexedDB is unavailable in this environment'));
    }

    this.dbPromise = new Promise((resolve, reject) => {
      const req = this.idbFactory!.open(HANGOUT_DB_NAME, HANGOUT_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORES.credentials)) {
          db.createObjectStore(STORES.credentials, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.prompts)) {
          db.createObjectStore(STORES.prompts, { keyPath: 'characterId' });
        }
        if (!db.objectStoreNames.contains(STORES.transcripts)) {
          const store = db.createObjectStore(STORES.transcripts, { keyPath: 'id' });
          store.createIndex('by_character', 'characterId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.pendingIntents)) {
          db.createObjectStore(STORES.pendingIntents, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error('Failed to open IndexedDB'));
      };
    });

    return this.dbPromise;
  }

  async getCredential(): Promise<LocalAiCredential | null> {
    const db = await this.openDb();
    const tx = db.transaction(STORES.credentials, 'readonly');
    const result = await reqToPromise<LocalAiCredential | undefined>(
      tx.objectStore(STORES.credentials).get('default'),
    );
    await txDone(tx);
    return result ?? null;
  }

  async saveCredential(input: Omit<LocalAiCredential, 'id' | 'updatedAt'>): Promise<LocalAiCredential> {
    const db = await this.openDb();
    const record: LocalAiCredential = {
      id: 'default',
      apiKey: input.apiKey.trim(),
      apiBaseUrl: input.apiBaseUrl?.trim() || undefined,
      model: input.model?.trim() || undefined,
      updatedAt: new Date().toISOString(),
    };
    const tx = db.transaction(STORES.credentials, 'readwrite');
    tx.objectStore(STORES.credentials).put(record);
    await txDone(tx);
    return record;
  }

  async clearCredential(): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(STORES.credentials, 'readwrite');
    tx.objectStore(STORES.credentials).delete('default');
    await txDone(tx);
  }

  async getPromptOverride(characterId: string): Promise<LocalPromptOverride | null> {
    const db = await this.openDb();
    const tx = db.transaction(STORES.prompts, 'readonly');
    const result = await reqToPromise<LocalPromptOverride | undefined>(
      tx.objectStore(STORES.prompts).get(characterId),
    );
    await txDone(tx);
    return result ?? null;
  }

  async savePromptOverride(characterId: string, instructions: string): Promise<LocalPromptOverride> {
    const db = await this.openDb();
    const record: LocalPromptOverride = {
      characterId,
      instructions: instructions.trim(),
      updatedAt: new Date().toISOString(),
    };
    const tx = db.transaction(STORES.prompts, 'readwrite');
    tx.objectStore(STORES.prompts).put(record);
    await txDone(tx);
    return record;
  }

  async clearPromptOverride(characterId: string): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(STORES.prompts, 'readwrite');
    tx.objectStore(STORES.prompts).delete(characterId);
    await txDone(tx);
  }

  async appendTranscript(
    entry: Omit<HangoutTranscriptEntry, 'id' | 'createdAt' | 'seq'>,
  ): Promise<HangoutTranscriptEntry> {
    const db = await this.openDb();
    const seq = nextSeq();
    const record: HangoutTranscriptEntry = {
      ...entry,
      id: `${Date.now()}_${seq}_${Math.random().toString(36).slice(2, 6)}`,
      createdAt: new Date().toISOString(),
      seq,
    };
    const tx = db.transaction(STORES.transcripts, 'readwrite');
    tx.objectStore(STORES.transcripts).put(record);
    await txDone(tx);
    return record;
  }

  async listTranscript(characterId: string, limit = 20): Promise<HangoutTranscriptEntry[]> {
    if (limit <= 0) return [];
    const db = await this.openDb();
    const tx = db.transaction(STORES.transcripts, 'readonly');
    const store = tx.objectStore(STORES.transcripts);
    const matched = await reqToPromise<HangoutTranscriptEntry[]>(
      store.index('by_character').getAll(characterId),
    );
    await txDone(tx);
    return matched
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.seq ?? 0) - (b.seq ?? 0))
      .slice(-limit);
  }

  async clearTranscript(characterId: string): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(STORES.transcripts, 'readwrite');
    const store = tx.objectStore(STORES.transcripts);
    const matched = await reqToPromise<HangoutTranscriptEntry[]>(
      store.index('by_character').getAll(characterId),
    );
    for (const item of matched) {
      store.delete(item.id);
    }
    await txDone(tx);
  }

  async savePendingIntent(gameId: string, intent: PendingHangoutIntent['intent']): Promise<PendingHangoutIntent> {
    const db = await this.openDb();
    const seq = nextSeq();
    const record: PendingHangoutIntent = {
      id: `${gameId}:${intent.character_id}:${Date.now()}_${seq}`,
      gameId,
      intent,
      createdAt: new Date().toISOString(),
    };
    const tx = db.transaction(STORES.pendingIntents, 'readwrite');
    tx.objectStore(STORES.pendingIntents).put(record);
    await txDone(tx);
    return record;
  }

  async listPendingIntents(): Promise<PendingHangoutIntent[]> {
    const db = await this.openDb();
    const tx = db.transaction(STORES.pendingIntents, 'readonly');
    const all = await reqToPromise<PendingHangoutIntent[]>(
      tx.objectStore(STORES.pendingIntents).getAll(),
    );
    await txDone(tx);
    return all;
  }

  async deletePendingIntent(id: string): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(STORES.pendingIntents, 'readwrite');
    tx.objectStore(STORES.pendingIntents).delete(id);
    await txDone(tx);
  }

  /** Purges all local hangout credentials, prompts, transcripts, and pending intents (e.g. on logout). */
  async clearAll(): Promise<void> {
    const db = await this.openDb();
    const storeNames = [
      STORES.credentials,
      STORES.prompts,
      STORES.transcripts,
      STORES.pendingIntents,
    ];
    for (const name of storeNames) {
      const tx = db.transaction(name, 'readwrite');
      tx.objectStore(name).clear();
      await txDone(tx);
    }
  }
}

export const hangoutIdb = new HangoutIdbStore();
