import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { oltpPool } from '@las-flores/infra';

// Migration 114. Everything happens in one transaction that is rolled back, so no row outlives the test and no other
// suite's progress rows are changed. Ids are gen_random_uuid(), so nothing can collide.
const sql = fs.readFileSync(path.resolve(process.cwd(), 'src/database/migrations/114_game_wide_dialogue_vars.sql'), 'utf-8');

describe('114 game-wide dialogue vars', () => {
  test('folds older dialogues into the newest row; newest value wins; re-running changes nothing', async () => {
    const client = await oltpPool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [game] } = await client.query('INSERT INTO runtime.games (player_id) VALUES (gen_random_uuid()) RETURNING player_id, game_id');
      const add = (slug: string, state: object, stats: object, beat: string | null, at: string) => client.query(
        `INSERT INTO runtime.game_dialogue_progress (player_id, game_id, dialogue_slug, current_node_id, revision_id, state, stats, story_beat, updated_at)
         VALUES ($1, $2, $3, 'n', gen_random_uuid(), $4, $5, $6, $7)`,
        [game.player_id, game.game_id, slug, JSON.stringify(state), JSON.stringify(stats), beat, at],
      );
      await add('a', { act: 'one', met: 'yes' }, { trust: 3 }, 'beat_a', '2026-01-01');
      await add('b', { act: 'two' }, {}, null, '2026-01-02');
      const newest = async () => (await client.query(
        'SELECT dialogue_slug, state, stats, story_beat FROM runtime.game_dialogue_progress WHERE game_id = $1 ORDER BY updated_at DESC LIMIT 1', [game.game_id],
      )).rows[0];
      const merged = { dialogue_slug: 'b', state: { act: 'two', met: 'yes' }, stats: { trust: 3 }, story_beat: 'beat_a' };
      await client.query(sql);
      expect(await newest()).toEqual(merged);
      await client.query(sql);
      expect(await newest()).toEqual(merged);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
