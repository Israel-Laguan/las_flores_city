// api/contracts/src/artifact/dialogue-artifact.ts
// SC-407: Compiled dialogue artifact payload, canonical bytes, and content hash.
// Identity: artifact_id === content_hash === sha256Hex(stringifyDialogueArtifact(payload)).

import {
  DIALOGUE_SCHEMA_VERSION,
  InvalidDialogueDefError,
  dialogueDefFromJSON,
  dialogueDefToJSON,
  extractDialogueFlags,
  type DialogueDef,
} from '../dialogue/dialogue-def.js';
import { createArtifactId, type ArtifactId } from './artifact.js';
import { sha256Hex } from './scene-artifact.js';

export const DIALOGUE_ARTIFACT_SCHEMA_VERSION = 1 as const;

export interface DialogueArtifactPayload {
  dialogue: DialogueDef;
  /** Sorted, unique list of flag slugs referenced by conditions or effects. */
  flags: string[];
}

export class InvalidDialogueArtifactError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`Invalid dialogue artifact: ${problems.join('; ')}`);
    this.name = 'InvalidDialogueArtifactError';
    this.problems = problems;
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function dialogueArtifactPayloadToJSON(payload: DialogueArtifactPayload): Record<string, unknown> {
  return {
    dialogue: dialogueDefToJSON(payload.dialogue),
    flags: [...new Set(payload.flags)].sort(),
    schema_version: DIALOGUE_ARTIFACT_SCHEMA_VERSION,
  };
}

export function stringifyDialogueArtifact(payload: DialogueArtifactPayload): string {
  return JSON.stringify(dialogueArtifactPayloadToJSON(payload));
}

export function dialogueArtifactContentHash(payload: DialogueArtifactPayload): ArtifactId {
  return createArtifactId(sha256Hex(stringifyDialogueArtifact(payload)));
}

export function dialogueArtifactPayloadFromJSON(value: unknown): DialogueArtifactPayload {
  if (!isPlainObject(value)) {
    throw new InvalidDialogueArtifactError(['payload must be an object']);
  }
  const problems: string[] = [];
  for (const k of Object.keys(value)) {
    if (!['dialogue', 'flags', 'schema_version'].includes(k)) {
      problems.push(`unknown field '${k}'`);
    }
  }
  if (value.schema_version !== DIALOGUE_ARTIFACT_SCHEMA_VERSION) {
    problems.push(`schema_version must be ${DIALOGUE_ARTIFACT_SCHEMA_VERSION}`);
  }
  if (!Array.isArray(value.flags) || value.flags.some((f) => typeof f !== 'string')) {
    problems.push('flags must be an array of strings');
  }
  if (problems.length > 0) {
    throw new InvalidDialogueArtifactError(problems);
  }

  let dialogue: DialogueDef;
  try {
    dialogue = dialogueDefFromJSON(value.dialogue);
  } catch (err) {
    if (err instanceof InvalidDialogueDefError) {
      throw new InvalidDialogueArtifactError(err.issues.map((i) => `${i.path || '<root>'}: ${i.message}`));
    }
    throw err;
  }

  const expectedFlags = extractDialogueFlags(dialogue);
  const actualFlags = value.flags as string[];
  if (JSON.stringify(actualFlags) !== JSON.stringify(expectedFlags)) {
    throw new InvalidDialogueArtifactError([
      `flags [${actualFlags.join(', ')}] do not match derived flags [${expectedFlags.join(', ')}]`,
    ]);
  }
  if (dialogue.schema_version !== DIALOGUE_SCHEMA_VERSION) {
    throw new InvalidDialogueArtifactError([`dialogue.schema_version must be ${DIALOGUE_SCHEMA_VERSION}`]);
  }

  return { dialogue, flags: expectedFlags };
}

export function dialogueArtifactFromBytes(bytes: string): DialogueArtifactPayload {
  let value: unknown;
  try {
    value = JSON.parse(bytes);
  } catch {
    throw new InvalidDialogueArtifactError(['bytes are not valid JSON']);
  }
  return dialogueArtifactPayloadFromJSON(value);
}
