// api/planning/src/canon/dialogue-repository.ts
// SC-407: planning storage contract for dialogue definitions.
// Mirrors SceneDefRepository: create, get, list, upsertIfChanged, retire (never delete).

import { createHash } from 'node:crypto';
import {
  DIALOGUE_SCHEMA_VERSION,
  InvalidDialogueDefError,
  dialogueDefFromJSON,
  dialogueDefToJSON,
  validateDialogueDef,
  type DialogueDef,
} from '@las-flores/api-contracts';
import type { RetireResult } from './flag-registry.js';
import type { UpsertResult } from './scene-def-repository.js';

export interface DialogueRecord {
  slug: string;
  schemaVersion: number;
  dialogue: DialogueDef;
  contentHash: string;
  createdAt: string;
  updatedAt: string;
  retiredAt: string | null;
}

export interface ListDialoguesOptions {
  includeRetired?: boolean;
}

export class DialogueRetiredError extends Error {
  constructor(slug: string) {
    super(`Dialogue '${slug}' is retired and cannot be written`);
    this.name = 'DialogueRetiredError';
  }
}

export function dialogueDefContentHash(dialogue: DialogueDef): string {
  return createHash('sha256').update(JSON.stringify(dialogueDefToJSON(dialogue))).digest('hex');
}

export interface DialogueRepository {
  create(dialogue: DialogueDef): Promise<DialogueRecord>;
  get(slug: string): Promise<DialogueRecord | undefined>;
  list(options?: ListDialoguesOptions): Promise<DialogueRecord[]>;
  upsertIfChanged(dialogue: DialogueDef): Promise<UpsertResult<DialogueRecord>>;
  retire(slug: string): Promise<RetireResult>;
}

function normalise(dialogue: DialogueDef): { dialogue: DialogueDef; contentHash: string } {
  const res = validateDialogueDef(dialogue);
  if (!res.valid) throw new InvalidDialogueDefError(res.issues);
  const copy = dialogueDefFromJSON(dialogueDefToJSON(dialogue));
  return { dialogue: copy, contentHash: dialogueDefContentHash(copy) };
}

const cloneRecord = (r: DialogueRecord): DialogueRecord => ({
  ...r,
  dialogue: dialogueDefFromJSON(dialogueDefToJSON(r.dialogue)),
});

export class InMemoryDialogueRepository implements DialogueRepository {
  private readonly rows = new Map<string, DialogueRecord>();

  async create(dialogue: DialogueDef): Promise<DialogueRecord> {
    const { dialogue: clean, contentHash } = normalise(dialogue);
    if (this.rows.has(clean.slug)) {
      throw new Error(`Dialogue '${clean.slug}' already exists`);
    }
    const now = new Date().toISOString();
    const rec: DialogueRecord = {
      slug: clean.slug,
      schemaVersion: DIALOGUE_SCHEMA_VERSION,
      dialogue: clean,
      contentHash,
      createdAt: now,
      updatedAt: now,
      retiredAt: null,
    };
    this.rows.set(clean.slug, rec);
    return cloneRecord(rec);
  }

  async get(slug: string): Promise<DialogueRecord | undefined> {
    const rec = this.rows.get(slug);
    return rec ? cloneRecord(rec) : undefined;
  }

  async list(options: ListDialoguesOptions = {}): Promise<DialogueRecord[]> {
    const out: DialogueRecord[] = [];
    for (const rec of this.rows.values()) {
      if (!options.includeRetired && rec.retiredAt !== null) continue;
      out.push(cloneRecord(rec));
    }
    return out.sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0,
    );
  }

  async upsertIfChanged(dialogue: DialogueDef): Promise<UpsertResult<DialogueRecord>> {
    const { dialogue: clean, contentHash } = normalise(dialogue);
    const existing = this.rows.get(clean.slug);
    if (!existing) {
      return { status: 'created', record: await this.create(clean) };
    }
    if (existing.retiredAt !== null) {
      throw new DialogueRetiredError(clean.slug);
    }
    if (existing.contentHash === contentHash) {
      return { status: 'unchanged', record: cloneRecord(existing) };
    }
    const updated: DialogueRecord = {
      ...existing,
      schemaVersion: DIALOGUE_SCHEMA_VERSION,
      dialogue: clean,
      contentHash,
      updatedAt: new Date().toISOString(),
    };
    this.rows.set(clean.slug, updated);
    return { status: 'updated', record: cloneRecord(updated) };
  }

  async retire(slug: string): Promise<RetireResult> {
    const existing = this.rows.get(slug);
    if (!existing) return { success: false, error: `Dialogue '${slug}' not found` };
    if (existing.retiredAt !== null) return { success: false, error: `Dialogue '${slug}' is already retired` };
    const now = new Date().toISOString();
    this.rows.set(slug, { ...existing, retiredAt: now, updatedAt: now });
    return { success: true, retiredSlug: slug };
  }
}
