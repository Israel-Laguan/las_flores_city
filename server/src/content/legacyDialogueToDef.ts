// SC-901: converts a legacy dialogue tree (content/dialogues/**) into the runtime DialogueDef. Pure: UUIDs become
// slugs through `slugOf`. Anything it does not understand throws, so content cannot lose a mechanic unnoticed; the
// few fields legacy never acted on are dropped with a warning.
import {
  and, dialogueDefFromJSON, flag, not, or,
  type AxisBound, type ConditionExpr, type DialogueDef, type DialogueEffects, type DialogueGate, type Gated,
} from '@las-flores/api-contracts';
import { parseNumericComparison } from '@las-flores/shared';

type Raw = Record<string, any>;

const GATE_KEYS = [
  'required_flags', 'hidden_if', 'required_state', 'hidden_if_state', 'required_stats', 'hidden_if_stats',
  'required_relationship', 'hidden_if_relationship', 'required_posture', 'hidden_if_posture',
];
const METERS = ['friendship', 'romance', 'bond', 'vibe'];
/** Parsed by the legacy schema but never acted on by the server or the client. */
const INERT_EFFECTS = ['location_discovered', 'app_opened', 'message_read'];

function onlyKeys(raw: Raw, allowed: string[], at: string): void {
  const unknown = Object.keys(raw).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) throw new Error(`${at}: cannot convert ${unknown.join(', ')}`);
}

function bound(comparison: string, at: string): AxisBound {
  const c = parseNumericComparison(comparison);
  // Relationship axes and meters are integers, so strict comparisons become inclusive bounds. Stats are not: see statGate.
  switch (c?.op) {
    case 'gt': return { min: c.n + 1 };
    case 'gte': return { min: c.n };
    case 'lt': return { max: c.n - 1 };
    case 'lte': return { max: c.n };
    case 'eq': return { min: c.n, max: c.n };
    default: throw new Error(`${at}: cannot convert comparison '${comparison}'`);
  }
}

const bounds = (raw: Raw, at: string): Record<string, AxisBound> =>
  Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, bound(v, `${at}.${k}`)]));

/** Stats can be fractional, so `> n` is written as "not `<= n`": a bound for the opposite list. */
function statGate(key: string, comparison: string, at: string): { gate: DialogueGate; negated: boolean } {
  const c = parseNumericComparison(comparison);
  if (c?.op === 'gt') return { gate: { stats: { [key]: { max: c.n } } }, negated: true };
  if (c?.op === 'lt') return { gate: { stats: { [key]: { min: c.n } } }, negated: true };
  return { gate: { stats: { [key]: bound(comparison, `${at}.${key}`) } }, negated: false };
}

export interface LegacyDialogueConversion {
  def: DialogueDef;
  warnings: string[];
}

export function legacyDialogueToDef(tree: Raw, slug: string, slugOf: (characterId: string) => string | undefined): LegacyDialogueConversion {
  const warnings: string[] = [];

  const character = (id: string | undefined, at: string): string | undefined => {
    const found = id ? slugOf(id) : undefined;
    if (id && !found) warnings.push(`${at}: unknown character ${id}, dropped`);
    return found;
  };

  const relationshipGate = (raw: Raw, target: string | undefined, at: string): DialogueGate | undefined => {
    const { target_character_id, neutral_default, axes, status, flags, ...rest } = raw;
    onlyKeys(rest, METERS, at);
    const who = target_character_id ? character(target_character_id, at) : target;
    if (!who) return undefined;
    return {
      relationship: {
        character: who,
        gate: {
          ...(axes ? { axes: bounds(axes, at) } : {}),
          ...(Object.keys(rest).length > 0 ? { meters: bounds(rest, at) } : {}),
          ...(status ? { status: [status] } : {}),
          ...(flags ? { flags } : {}),
        },
        ...(neutral_default ? { assume_stranger: true } : {}),
      },
    };
  };

  /** `target` is the character a gate means when it names none. */
  const gates = (raw: Raw, target: string | undefined, at: string): Gated => {
    const conditions: ConditionExpr[] = [];
    const requires: DialogueGate[] = [];
    const hidden: DialogueGate[] = [];
    const trueFlags = (map: Raw, key: string) => Object.entries(map).map(([f, v]) => {
      if (v !== true) throw new Error(`${at}.${key}.${f}: only true can be converted`);
      return flag(f, true);
    });
    if (raw.required_flags) conditions.push(...trueFlags(raw.required_flags, 'required_flags'));
    if (raw.hidden_if) conditions.push(not(or(trueFlags(raw.hidden_if, 'hidden_if'))));
    if (raw.required_state) requires.push({ state: raw.required_state });
    if (raw.hidden_if_state) hidden.push(...Object.entries(raw.hidden_if_state as Record<string, string>).map(([k, v]) => ({ state: { [k]: v } })));
    for (const [key, list, opposite] of [['required_stats', requires, hidden], ['hidden_if_stats', hidden, requires]] as const) {
      for (const [stat, comparison] of Object.entries((raw[key] ?? {}) as Record<string, string>)) {
        const { gate, negated } = statGate(stat, comparison, at);
        (negated ? opposite : list).push(gate);
      }
    }
    if (raw.required_relationship) {
      const gate = relationshipGate(raw.required_relationship, target, at);
      if (gate) requires.push(gate);
      else {
        // Legacy hides a choice whose relationship requirement has no character to test.
        warnings.push(`${at}: required_relationship has no character, never available`);
        conditions.push({ type: 'false' });
      }
    }
    if (raw.hidden_if_relationship) {
      const { target_character_id, neutral_default, ...rest } = raw.hidden_if_relationship as Raw;
      const conditionCount = Object.values(rest).reduce((n: number, v) => n + (typeof v === 'object' ? Object.keys(v as object).length : 1), 0);
      // Legacy hides on ANY condition while one gate needs ALL of them; shipped content only ever uses one.
      if (conditionCount !== 1) throw new Error(`${at}.hidden_if_relationship: only a single condition can be converted`);
      const gate = relationshipGate(raw.hidden_if_relationship, target, at);
      if (gate) hidden.push(gate);
    }
    for (const [key, list] of [['required_posture', requires], ['hidden_if_posture', hidden]] as const) {
      if (!raw[key]) continue;
      if (!target) throw new Error(`${at}.${key}: no character to test`);
      list.push({ relationship: { character: target, gate: { posture: [raw[key]] }, assume_stranger: true } });
    }
    return {
      ...(conditions.length > 0 ? { condition: conditions.length === 1 ? conditions[0] : and(conditions) } : {}),
      ...(requires.length > 0 ? { requires } : {}),
      ...(hidden.length > 0 ? { hidden_if: hidden } : {}),
    };
  };

  /** `target` is who a relationship effect lands on when it names nobody. */
  const effects = (raw: Raw | undefined, target: string | undefined, choice: Raw, at: string): DialogueEffects | undefined => {
    const { relationship_effect: rel, flag_set, state_set, stat_set, story_beat, grant_credits, ...rest } = raw ?? {};
    onlyKeys(rest, INERT_EFFECTS, at);
    for (const k of Object.keys(rest)) warnings.push(`${at}.${k}: never had an effect, dropped`);
    const out: DialogueEffects = {
      ...(flag_set ? { flag_set } : {}),
      ...(state_set ? { state_set } : {}),
      ...(stat_set ? { stat_set } : {}),
      ...(story_beat ? { story_beat } : {}),
      ...(grant_credits ? { grant_credits: { currency: 'credits', ...grant_credits } } : {}),
      ...(choice.vault_unlock ? { vault_unlock: choice.vault_unlock } : {}),
      ...(choice.alignment_change ? { alignment_change: choice.alignment_change } : {}),
    };
    if (rel) {
      const { target_character_id, axes, status, flags, memory, ...meters } = rel as Raw;
      onlyKeys(meters, METERS, `${at}.relationship_effect`);
      const who = target_character_id ? character(target_character_id, at) : target;
      const delta = { ...axes, ...meters };
      const set = { ...(status ? { status } : {}), ...(flags ? { flags } : {}), ...(memory ? { memory } : {}) };
      if (!who) warnings.push(`${at}: relationship effect has no character, dropped`);
      else {
        if (Object.keys(delta).length > 0) out.relationship_delta = { [who]: delta };
        if (Object.keys(set).length > 0) out.relationship_set = { [who]: set };
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };

  const owner = character(tree.character_id, slug);
  // Legacy tested and changed only the speaker's relationship, so gates and effects on narrator nodes did nothing.
  // They mean the dialogue's own character (decided 2026-12-22). A named but unknown speaker is not the owner.
  const targetOf = (nodeId: string): string | undefined => {
    const id = tree.nodes[nodeId]?.speaker_id;
    return id ? slugOf(id) : owner;
  };

  const nodes = Object.fromEntries(Object.entries(tree.nodes as Record<string, Raw>).map(([id, n]) => {
    const at = `${slug}.${id}`;
    onlyKeys(n, ['id', 'type', 'speaker_id', 'text', 'thought', 'is_end', 'choices', 'effects', 'visual', 'conditions', 'metadata'], at);
    if (n.id !== id) warnings.push(`${at}: id '${n.id}' differs from its key, key used`);
    if (n.conditions) warnings.push(`${at}.conditions: never had an effect, dropped`);
    const speaker = character(n.speaker_id, at);
    const nodeEffects = effects(n.effects, targetOf(id), {}, at);
    return [id, {
      id, type: n.type, text: n.text,
      ...(speaker ? { speaker_id: speaker } : {}),
      ...(n.thought !== undefined ? { thought: n.thought } : {}),
      ...(n.is_end !== undefined ? { is_end: n.is_end } : {}),
      ...(n.visual ? { visual: n.visual } : {}),
      ...(nodeEffects ? { effects: nodeEffects } : {}),
      ...(n.choices ? { choices: n.choices.map((c: Raw) => {
        const cat = `${at}.${c.id}`;
        onlyKeys(c, ['id', 'text', 'next_node_id', 'time_block_cost', 'effects', 'vault_unlock', 'alignment_change', ...GATE_KEYS], cat);
        const choiceEffects = effects(c.effects, targetOf(c.next_node_id), c, cat);
        return {
          id: c.id, text: c.text, next_node_id: c.next_node_id,
          ...(c.time_block_cost ? { time_block_cost: c.time_block_cost.amount } : {}),
          ...gates(c, targetOf(id), cat),
          ...(choiceEffects ? { effects: choiceEffects } : {}),
        };
      }) } : {}),
    }];
  }));

  const meta: Raw = tree.metadata ?? {};
  if (meta.required_story_beat) throw new Error(`${slug}: cannot convert required_story_beat`);
  return {
    def: dialogueDefFromJSON({
      schema_version: 1, slug, title: tree.name, start_node_id: tree.start_node_id,
      ...gates(meta, owner, slug),
      nodes,
    }),
    warnings,
  };
}
