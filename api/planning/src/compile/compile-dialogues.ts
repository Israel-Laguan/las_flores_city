// api/planning/src/compile/compile-dialogues.ts
// SC-407: compile planning dialogue definitions into revision-scoped, content-addressed
// `dialogue` artifacts. DB-free: every dependency is a port.
//
// All-or-nothing: if any requested dialogue fails validation or speaker lookup (R10),
// `ok` is false and `records` is empty.

import {
  extractDialogueFlags,
  stringifyDialogueArtifact,
  validateDialogueDef,
  type DialogueArtifactPayload,
  type ValidationIssue,
} from '@las-flores/api-contracts';
import type { DialogueRepository } from '../canon/dialogue-repository.js';
import { buildArtifactRecord, type ArtifactRecord } from './artifact-store.js';
import type { ContentLookup } from './content-lookup.js';

export const DIALOGUE_COMPILE_ISSUE_CODES = {
  COMPILE_DIALOGUE_NOT_FOUND: 'COMPILE_DIALOGUE_NOT_FOUND',
  COMPILE_DIALOGUE_RETIRED: 'COMPILE_DIALOGUE_RETIRED',
  COMPILE_DIALOGUE_SPEAKER_MISSING: 'COMPILE_DIALOGUE_SPEAKER_MISSING',
} as const;

export interface CompileDialoguesDeps {
  dialogues: DialogueRepository;
  content?: Pick<ContentLookup, 'characters'>;
  now?: () => Date;
}

export interface CompileDialoguesOptions {
  slugs?: readonly string[];
}

export interface CompileDialogueEntry {
  slug: string;
  status: 'compiled' | 'failed';
  artifact_id: string | null;
  issues: ValidationIssue[];
}

export interface CompileDialoguesResult {
  ok: boolean;
  entries: CompileDialogueEntry[];
  issues: ValidationIssue[];
  /** Sorted by slug. EMPTY unless `ok`. */
  records: ArtifactRecord[];
}

interface PendingDialogue {
  slug: string;
  payload?: DialogueArtifactPayload;
  speakers: Array<{ slug: string; path: string }>;
  issues: ValidationIssue[];
}

const err = (code: string, path: string, message: string): ValidationIssue => ({
  code,
  path,
  message,
  severity: 'error',
});

export async function compileDialogues(
  deps: CompileDialoguesDeps,
  options: CompileDialoguesOptions = {},
): Promise<CompileDialoguesResult> {
  const slugs = [...new Set(options.slugs ?? (await deps.dialogues.list()).map((r) => r.slug))].sort();
  const pending: PendingDialogue[] = [];

  for (const slug of slugs) {
    const p: PendingDialogue = { slug, speakers: [], issues: [] };
    pending.push(p);
    const rec = await deps.dialogues.get(slug);
    if (!rec) {
      p.issues.push(err(DIALOGUE_COMPILE_ISSUE_CODES.COMPILE_DIALOGUE_NOT_FOUND, '', `dialogue '${slug}' does not exist`));
      continue;
    }
    if (rec.retiredAt !== null) {
      p.issues.push(err(DIALOGUE_COMPILE_ISSUE_CODES.COMPILE_DIALOGUE_RETIRED, '', `dialogue '${slug}' is retired`));
      continue;
    }
    const validation = validateDialogueDef(rec.dialogue);
    p.issues.push(...validation.issues);
    if (!validation.valid) continue;

    for (const [nodeId, node] of Object.entries(rec.dialogue.nodes)) {
      if (node.speaker_id !== undefined && node.speaker_id.length > 0) {
        p.speakers.push({ slug: node.speaker_id, path: `nodes.${nodeId}.speaker_id` });
      }
    }
    p.payload = {
      dialogue: rec.dialogue,
      flags: extractDialogueFlags(rec.dialogue),
    };
  }

  if (deps.content) {
    const speakerSlugs = [...new Set(pending.flatMap((p) => p.speakers.map((s) => s.slug)))].sort();
    const known = speakerSlugs.length > 0 ? await deps.content.characters(speakerSlugs) : new Set<string>();
    for (const p of pending) {
      for (const s of p.speakers) {
        if (!known.has(s.slug)) {
          p.issues.push(
            err(
              DIALOGUE_COMPILE_ISSUE_CODES.COMPILE_DIALOGUE_SPEAKER_MISSING,
              s.path,
              `speaker character '${s.slug}' does not exist`,
            ),
          );
        }
      }
    }
  }

  const failed = (p: PendingDialogue) => p.issues.some((i) => i.severity === 'error');
  const ok = pending.every((p) => !failed(p));
  const createdAt = (deps.now ?? (() => new Date()))().toISOString();
  const records: ArtifactRecord[] = [];
  const entries: CompileDialogueEntry[] = pending.map((p) => {
    if (failed(p) || !p.payload) {
      return { slug: p.slug, status: 'failed', artifact_id: null, issues: p.issues };
    }
    const rec = buildArtifactRecord('dialogue', p.slug, stringifyDialogueArtifact(p.payload), createdAt);
    if (ok) records.push(rec);
    return { slug: p.slug, status: 'compiled', artifact_id: rec.artifact.artifact_id, issues: p.issues };
  });

  return {
    ok,
    entries,
    issues: entries.flatMap((e) => e.issues),
    records,
  };
}
