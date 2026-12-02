import { describe, expect, it } from '@jest/globals';
import { findForbiddenColumns } from './schemaGuard';

const col = (table_schema: string, table_name: string, column_name: string) => ({ table_schema, table_name, column_name });

describe('findForbiddenColumns', () => {
  it('accepts the zero-PII identity shape', () => {
    expect(findForbiddenColumns(['player_id', 'handle', 'created_at', 'credential_id', 'public_key', 'sign_count', 'transports', 'last_used_at']
      .map((c) => col('identity', 'players', c)))).toEqual([]);
  });

  it.each(['email', 'phone_number', 'home_address', 'real_name', 'full_name', 'birth_date', 'birthday'])('flags identity.%s', (name) => {
    expect(findForbiddenColumns([col('identity', 'players', name)])).toHaveLength(1);
  });

  it('does not apply the PII rule outside identity', () => {
    expect(findForbiddenColumns([col('planning', 'characters', 'birth_year')])).toEqual([]);
  });

  it.each(['ai_key', 'ai_key_encrypted', 'system_prompt', 'user_prompt_text'])('flags %s in any schema', (name) => {
    expect(findForbiddenColumns([col('runtime', 'games', name)])).toHaveLength(1);
  });
});
