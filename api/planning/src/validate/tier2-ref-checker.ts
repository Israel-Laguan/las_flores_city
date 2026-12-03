// api/planning/src/validate/tier2-ref-checker.ts
// SC-604: Tier-2 reference checks against canon + within-plan deltas.

import {
  createValidationResult,
  extractFlagSlugs,
  isConditionExpr,
  type PlanDelta,
  type ValidationIssue,
  type ValidationResult,
} from '@las-flores/api-contracts';
import type { ContentLookup } from '../compile/content-lookup.js';
import { deltaKey } from '../plan/merge-delta.js';

export const TIER2_ISSUE_CODES = {
  TIER2_LOCATION_MISSING: 'TIER2_LOCATION_MISSING',
  TIER2_CHARACTER_MISSING: 'TIER2_CHARACTER_MISSING',
  TIER2_DIALOGUE_MISSING: 'TIER2_DIALOGUE_MISSING',
  TIER2_SCENE_MISSING: 'TIER2_SCENE_MISSING',
  TIER2_FLAG_MISSING: 'TIER2_FLAG_MISSING',
  PLAN_DELTA_STALE_BASE_HASH: 'PLAN_DELTA_STALE_BASE_HASH',
} as const;

export type Tier2IssueCode = (typeof TIER2_ISSUE_CODES)[keyof typeof TIER2_ISSUE_CODES];

export interface PlanCanonLookup extends ContentLookup {
  scenes?(slugs: readonly string[]): Promise<ReadonlySet<string>>;
  flags?(slugs: readonly string[]): Promise<ReadonlySet<string>>;
  canonHashes?(keys: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

interface RefItem {
  kind: 'location' | 'character' | 'dialogue' | 'scene' | 'flag';
  id: string;
  path: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Extracts array elements from either a plain array or a MODIFY `{ $add: [...] }` patch, preserving path. */
function arrayItems(v: unknown, basePath: string): Array<{ item: unknown; path: string }> {
  if (Array.isArray(v)) return v.map((item, i) => ({ item, path: `${basePath}[${i}]` }));
  if (isObj(v) && Array.isArray(v.$add)) return v.$add.map((item, i) => ({ item, path: `${basePath}.$add[${i}]` }));
  return [];
}

function collectPlanSets(deltas: readonly PlanDelta[]) {
  const byOp = (type: PlanDelta['entity_type'], op: PlanDelta['op']) =>
    new Set(deltas.filter((d) => d.entity_type === type && d.op === op).map((d) => d.entity_slug));
  return {
    location: { added: byOp('location', 'ADD'), deleted: byOp('location', 'DELETE') },
    character: { added: byOp('character', 'ADD'), deleted: byOp('character', 'DELETE') },
    dialogue: { added: byOp('dialogue', 'ADD'), deleted: byOp('dialogue', 'DELETE') },
    scene: { added: byOp('scene_def', 'ADD'), deleted: byOp('scene_def', 'DELETE') },
    flag: { added: byOp('flag', 'ADD'), deleted: byOp('flag', 'DELETE') },
  };
}

function collectConditionAndEffectFlags(
  obj: Record<string, unknown>,
  basePath: string,
  add: (kind: RefItem['kind'], id: string, path: string) => void,
): void {
  if (isConditionExpr(obj.condition)) {
    extractFlagSlugs(obj.condition).forEach((f) => add('flag', f, `${basePath}.condition`));
  }
  if (isObj(obj.effects) && isObj(obj.effects.flag_set)) {
    for (const f of Object.keys(obj.effects.flag_set)) {
      add('flag', f, `${basePath}.effects.flag_set.${f}`);
    }
  }
}

function extractDeltaRefs(d: PlanDelta, prefix: string): RefItem[] {
  if (d.op === 'DELETE' || !d.payload) return [];
  const p = d.payload;
  const out: RefItem[] = [];
  const add = (kind: RefItem['kind'], id: string, path: string) => out.push({ kind, id, path });

  if (d.entity_type === 'scene_def') {
    if (typeof p.location === 'string') add('location', p.location, `${prefix}.payload.location`);
    for (const { item, path } of arrayItems(p.role_slots, `${prefix}.payload.role_slots`)) {
      if (isObj(item) && typeof item.cast === 'string') add('character', item.cast, `${path}.cast`);
    }
    for (const { item, path } of arrayItems(p.dialogue_refs, `${prefix}.payload.dialogue_refs`)) {
      if (typeof item === 'string') add('dialogue', item, path);
    }
    if (isConditionExpr(p.availability)) {
      extractFlagSlugs(p.availability).forEach((f) => add('flag', f, `${prefix}.payload.availability`));
    }
  } else if (d.entity_type === 'scene_overlay') {
    if (typeof p.base_scene_slug === 'string') add('scene', p.base_scene_slug, `${prefix}.payload.base_scene_slug`);
    if (isConditionExpr(p.availability)) {
      extractFlagSlugs(p.availability).forEach((f) => add('flag', f, `${prefix}.payload.availability`));
    }
    for (const { item: op, path } of arrayItems(p.ops, `${prefix}.payload.ops`)) {
      if (!isObj(op)) continue;
      if (op.op === 'cast_slot' && typeof op.cast === 'string') {
        add('character', op.cast, `${path}.cast`);
      } else if (op.op === 'add_role_slot' && isObj(op.slot) && typeof op.slot.cast === 'string') {
        add('character', op.slot.cast, `${path}.slot.cast`);
      } else if (op.op === 'add_dialogue_refs' && Array.isArray(op.refs)) {
        op.refs.forEach((r, ri) => {
          if (typeof r === 'string') add('dialogue', r, `${path}.refs[${ri}]`);
        });
      }
    }
  } else if (d.entity_type === 'dialogue' && isObj(p.nodes)) {
    for (const [nid, node] of Object.entries(p.nodes)) {
      if (!isObj(node)) continue;
      const nodePath = `${prefix}.payload.nodes.${nid}`;
      if (typeof node.speaker_id === 'string' && node.speaker_id.length > 0) {
        add('character', node.speaker_id, `${nodePath}.speaker_id`);
      }
      collectConditionAndEffectFlags(node, nodePath, add);
      if (Array.isArray(node.choices)) {
        node.choices.forEach((c, ci) => {
          if (isObj(c)) collectConditionAndEffectFlags(c, `${nodePath}.choices[${ci}]`, add);
        });
      }
    }
  } else if (d.entity_type === 'fact' && typeof p.owner_character_id === 'string') {
    add('character', p.owner_character_id, `${prefix}.payload.owner_character_id`);
  }

  return out;
}

const KIND_ISSUE_CODE: Record<RefItem['kind'], Tier2IssueCode> = {
  location: TIER2_ISSUE_CODES.TIER2_LOCATION_MISSING,
  character: TIER2_ISSUE_CODES.TIER2_CHARACTER_MISSING,
  dialogue: TIER2_ISSUE_CODES.TIER2_DIALOGUE_MISSING,
  scene: TIER2_ISSUE_CODES.TIER2_SCENE_MISSING,
  flag: TIER2_ISSUE_CODES.TIER2_FLAG_MISSING,
};

/** Validates cross-entity references in deltas against canon + within-plan additions/deletions. */
export async function checkTier2PlanRefs(
  deltas: readonly PlanDelta[],
  lookup: PlanCanonLookup,
): Promise<ValidationResult<Tier2IssueCode>> {
  const issues: ValidationIssue<Tier2IssueCode>[] = [];
  const plan = collectPlanSets(deltas);
  const refs = deltas.flatMap((d, i) => extractDeltaRefs(d, `deltas[${i}]`));

  const idsOf = (kind: RefItem['kind']) => [...new Set(refs.filter((r) => r.kind === kind).map((r) => r.id))];
  const [locIds, charIds, dlgIds, sceneIds, flagIds] = [
    idsOf('location'),
    idsOf('character'),
    idsOf('dialogue'),
    idsOf('scene'),
    idsOf('flag'),
  ];

  const [knownLocs, knownChars, knownDialogues, knownScenes, knownFlags, hashes] = await Promise.all([
    locIds.length > 0 ? lookup.locations(locIds) : new Map(),
    charIds.length > 0 ? lookup.characters(charIds) : new Set<string>(),
    lookup.dialogues && dlgIds.length > 0 ? lookup.dialogues(dlgIds) : undefined,
    lookup.scenes && sceneIds.length > 0 ? lookup.scenes(sceneIds) : undefined,
    lookup.flags && flagIds.length > 0 ? lookup.flags(flagIds) : undefined,
    lookup.canonHashes
      ? lookup.canonHashes(deltas.filter((d) => d.base_hash).map((d) => deltaKey(d.entity_type, d.entity_slug)))
      : undefined,
  ]);

  if (hashes) {
    deltas.forEach((d, idx) => {
      if (!d.base_hash) return;
      const current = hashes.get(deltaKey(d.entity_type, d.entity_slug));
      if (current && current !== d.base_hash) {
        issues.push({
          code: TIER2_ISSUE_CODES.PLAN_DELTA_STALE_BASE_HASH,
          path: `deltas[${idx}].base_hash`,
          message: `stale base_hash for ${d.entity_slug}`,
          severity: 'error',
        });
      }
    });
  }

  const canonByKind: Record<RefItem['kind'], ReadonlySet<string> | undefined> = {
    location: new Set(knownLocs.keys()),
    character: knownChars,
    dialogue: knownDialogues,
    scene: knownScenes,
    flag: knownFlags,
  };

  for (const r of refs) {
    const { added, deleted } = plan[r.kind];
    if (deleted.has(r.id)) {
      issues.push({
        code: KIND_ISSUE_CODE[r.kind],
        path: r.path,
        message: `unknown ${r.kind} '${r.id}'`,
        severity: 'error',
      });
      continue;
    }
    const canon = canonByKind[r.kind];
    if (!canon) continue;
    if (!added.has(r.id) && !canon.has(r.id)) {
      issues.push({
        code: KIND_ISSUE_CODE[r.kind],
        path: r.path,
        message: `unknown ${r.kind} '${r.id}'`,
        severity: 'error',
      });
    }
  }

  return createValidationResult(issues);
}
