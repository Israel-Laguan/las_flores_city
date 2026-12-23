// Issue codes and small helpers shared by the dialogue validators.
import type { ValidationIssue } from '../validation/issue.js';

export const DIALOGUE_ISSUE_CODES = {
  DIALOGUE_NOT_OBJECT: 'DIALOGUE_NOT_OBJECT',
  DIALOGUE_SCHEMA_VERSION_MISMATCH: 'DIALOGUE_SCHEMA_VERSION_MISMATCH',
  DIALOGUE_SLUG_INVALID: 'DIALOGUE_SLUG_INVALID',
  DIALOGUE_FIELD_MISSING: 'DIALOGUE_FIELD_MISSING',
  DIALOGUE_FIELD_TYPE: 'DIALOGUE_FIELD_TYPE',
  DIALOGUE_FIELD_UNKNOWN: 'DIALOGUE_FIELD_UNKNOWN',
  DIALOGUE_START_NODE_MISSING: 'DIALOGUE_START_NODE_MISSING',
  DIALOGUE_NODE_INVALID: 'DIALOGUE_NODE_INVALID',
  DIALOGUE_NODE_ID_MISMATCH: 'DIALOGUE_NODE_ID_MISMATCH',
  DIALOGUE_CHOICE_TARGET_MISSING: 'DIALOGUE_CHOICE_TARGET_MISSING',
  DIALOGUE_CHOICE_DUPLICATE_ID: 'DIALOGUE_CHOICE_DUPLICATE_ID',
  DIALOGUE_CONDITION_INVALID: 'DIALOGUE_CONDITION_INVALID',
  DIALOGUE_FLAG_INVALID: 'DIALOGUE_FLAG_INVALID',
  DIALOGUE_GATE_INVALID: 'DIALOGUE_GATE_INVALID',
} as const;

export type DialogueIssueCode = (typeof DIALOGUE_ISSUE_CODES)[keyof typeof DIALOGUE_ISSUE_CODES];

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const issue = (code: DialogueIssueCode, path: string, message: string): ValidationIssue => ({
  code,
  path,
  message,
  severity: 'error',
});

export function checkUnknownKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, at: string, issues: ValidationIssue[]): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      issues.push(issue(DIALOGUE_ISSUE_CODES.DIALOGUE_FIELD_UNKNOWN, at ? `${at}.${k}` : k, `unknown field '${k}'`));
    }
  }
}
