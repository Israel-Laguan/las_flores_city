import { describe, expect, test } from '@jest/globals';
import { flag } from '../condition/expression.js';
import { DIALOGUE_SCHEMA_VERSION, type DialogueDef } from '../dialogue/dialogue-def.js';
import {
  DIALOGUE_ARTIFACT_SCHEMA_VERSION,
  InvalidDialogueArtifactError,
  dialogueArtifactContentHash,
  dialogueArtifactFromBytes,
  dialogueArtifactPayloadFromJSON,
  stringifyDialogueArtifact,
  type DialogueArtifactPayload,
} from './dialogue-artifact.js';

const sampleDialogue: DialogueDef = {
  schema_version: DIALOGUE_SCHEMA_VERSION,
  slug: 'alley_chat',
  title: 'Alley Chat',
  start_node_id: 'start',
  nodes: {
    start: {
      id: 'start',
      type: 'narrator',
      text: 'Rain falls.',
      choices: [
        { id: 'enter', text: 'Go in', next_node_id: 'end', condition: flag('has_key', true) },
      ],
    },
    end: {
      id: 'end',
      type: 'narrator',
      text: 'Inside.',
      is_end: true,
      effects: { flag_set: { entered_alley: true } },
    },
  },
};

describe('DialogueArtifact contract (SC-407)', () => {
  test('canonical bytes and content hash are deterministic regardless of key insertion order', () => {
    const p1: DialogueArtifactPayload = {
      dialogue: sampleDialogue,
      flags: ['entered_alley', 'has_key'],
    };
    const p2: DialogueArtifactPayload = {
      flags: ['has_key', 'entered_alley'],
      dialogue: {
        title: sampleDialogue.title,
        start_node_id: sampleDialogue.start_node_id,
        slug: sampleDialogue.slug,
        schema_version: sampleDialogue.schema_version,
        nodes: {
          end: sampleDialogue.nodes.end,
          start: sampleDialogue.nodes.start,
        },
      },
    };
    expect(stringifyDialogueArtifact(p1)).toBe(stringifyDialogueArtifact(p2));
    expect(dialogueArtifactContentHash(p1)).toBe(dialogueArtifactContentHash(p2));
  });

  test('round-trips through bytes and rejects mismatched derived flags', () => {
    const payload: DialogueArtifactPayload = {
      dialogue: sampleDialogue,
      flags: ['entered_alley', 'has_key'],
    };
    const bytes = stringifyDialogueArtifact(payload);
    expect(dialogueArtifactFromBytes(bytes)).toEqual(payload);

    expect(() =>
      dialogueArtifactPayloadFromJSON({
        schema_version: DIALOGUE_ARTIFACT_SCHEMA_VERSION,
        dialogue: sampleDialogue,
        flags: ['wrong_flag'],
      }),
    ).toThrow(InvalidDialogueArtifactError);
  });
});
