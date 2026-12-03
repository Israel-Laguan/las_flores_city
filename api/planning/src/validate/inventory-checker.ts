// api/planning/src/validate/inventory-checker.ts
// SC-1005: Inventory consistency checker (enforces SC-S9 sequences S-A..S-E).

import {
  createValidationResult,
  type ItemEvent,
  type ItemPossessionState,
  type ValidationIssue,
  type ValidationResult,
} from '@las-flores/api-contracts';

export const INVENTORY_ISSUE_CODES = {
  INVENTORY_NEVER_ACQUIRED: 'INVENTORY_NEVER_ACQUIRED',
  INVENTORY_UNAVAILABLE_STATE: 'INVENTORY_UNAVAILABLE_STATE',
  INVENTORY_LOSE_UNHELD: 'INVENTORY_LOSE_UNHELD',
  INVENTORY_ALREADY_HELD: 'INVENTORY_ALREADY_HELD',
  INVENTORY_GIVE_MISSING_RECIPIENT: 'INVENTORY_GIVE_MISSING_RECIPIENT',
} as const;

export type InventoryIssueCode = (typeof INVENTORY_ISSUE_CODES)[keyof typeof INVENTORY_ISSUE_CODES];

/** Walks ordered ItemEvents per (character, item) and flags illegal possession transitions. */
export function checkInventoryConsistency(events: readonly ItemEvent[]): ValidationResult<InventoryIssueCode> {
  const issues: ValidationIssue<InventoryIssueCode>[] = [];
  const ledger = new Map<string, ItemPossessionState>();

  events.forEach((ev, idx) => {
    const path = `events[${idx}]`;
    const key = `${ev.character_id}|${ev.item_id}`;
    const state = ledger.get(key);

    if (ev.op === 'acquire') {
      if (state === 'acquired') {
        issues.push({
          code: INVENTORY_ISSUE_CODES.INVENTORY_ALREADY_HELD,
          path,
          message: `'${ev.character_id}' already holds '${ev.item_id}' (idempotent no-op)`,
          severity: 'hint',
        });
      } else {
        ledger.set(key, 'acquired');
      }
      return;
    }

    if (ev.op === 'lose' || ev.op === 'retire') {
      if (state !== 'acquired') {
        issues.push({
          code: INVENTORY_ISSUE_CODES.INVENTORY_LOSE_UNHELD,
          path,
          message: `cannot ${ev.op} ${state ?? 'unheld'} item '${ev.item_id}' for '${ev.character_id}'`,
          severity: 'error',
        });
      } else {
        ledger.set(key, ev.op === 'lose' ? 'lost' : 'retired');
      }
      return;
    }

    // use | give | consume
    if (!state) {
      issues.push({
        code: INVENTORY_ISSUE_CODES.INVENTORY_NEVER_ACQUIRED,
        path,
        message: `'${ev.character_id}' cannot ${ev.op} '${ev.item_id}' before acquiring it`,
        severity: 'error',
      });
    } else if (state !== 'acquired') {
      issues.push({
        code: INVENTORY_ISSUE_CODES.INVENTORY_UNAVAILABLE_STATE,
        path,
        message: `'${ev.character_id}' cannot ${ev.op} '${ev.item_id}' in state '${state}'`,
        severity: 'error',
      });
    } else if (ev.op === 'consume') {
      ledger.set(key, 'consumed');
    } else if (ev.op === 'give') {
      if (!ev.recipient_id) {
        issues.push({
          code: INVENTORY_ISSUE_CODES.INVENTORY_GIVE_MISSING_RECIPIENT,
          path: `${path}.recipient_id`,
          message: `give event for '${ev.item_id}' by '${ev.character_id}' requires recipient_id`,
          severity: 'error',
        });
        return;
      }
      ledger.set(key, 'retired');
      ledger.set(`${ev.recipient_id}|${ev.item_id}`, 'acquired');
    }
  });

  return createValidationResult(issues);
}
