import { describe, expect, test } from '@jest/globals';
import { advanceTime } from '@las-flores/api-runtime';
import { pgWorldPorts } from './PgWorldStateAdapter.js';

describe('pgWorldPorts', () => {
  test('clock get/set map to runtime.games columns', async () => {
    const calls: Array<[string, unknown[] | undefined]> = [];
    const ports = pgWorldPorts(async (text, params) => {
      calls.push([text, params]);
      return { rows: text.startsWith('SELECT') ? [{ current_day: 4, time_blocks: 7 }] : [], rowCount: 1 };
    });
    expect(await ports.clock.get('g')).toEqual({ day: 4, timeBlocks: 7 });
    expect(calls[0]).toEqual(['SELECT current_day, time_blocks FROM runtime.games WHERE game_id = $1 FOR UPDATE', ['g']]);
    await ports.clock.set('g', { day: 5, timeBlocks: 0 });
    expect(calls[1]).toEqual([expect.stringContaining('UPDATE runtime.games'), ['g', 5, 0]]);
  });
  test('unknown game throws', async () => {
    await expect(pgWorldPorts(async () => ({ rows: [], rowCount: 0 })).clock.get('g')).rejects.toThrow('no game');
  });
  test('commitments.listPending returns only what the query returned, mapped', async () => {
    let seen: [string, unknown[] | undefined] | undefined;
    const ports = pgWorldPorts(async (text, params) => { seen = [text, params]; return { rows: [{ game_id: 'g', commitment_id: 'k', character_id: 'c', deadline_day: 2, scene_id: null, status: 'PENDING', on_miss_effects: [] }], rowCount: 1 }; });
    expect(await ports.commitments.listPending('g')).toEqual([{ gameId: 'g', commitmentId: 'k', characterId: 'c', deadlineDay: 2, sceneId: null, status: 'PENDING', onMissEffects: [] }]);
    expect(seen?.[1]).toEqual(['g']);
    expect(seen?.[0]).toMatch(/WHERE game_id = \$1 AND status = 'PENDING'/);
  });

  test('requires an explicit query function (no autocommit default)', () => {
    expect(() => (pgWorldPorts as unknown as () => unknown)()).toThrow(TypeError);
  });

  test('mid-tick failure in advanceTime propagates after clock write so a surrounding tx rolls back', async () => {
    const writes: string[] = [];
    const ports = pgWorldPorts(async (text) => {
      if (text.startsWith('SELECT current_day')) return { rows: [{ current_day: 1, time_blocks: 0 }], rowCount: 1 };
      if (text.startsWith('UPDATE runtime.games')) {
        writes.push('clock');
        return { rows: [], rowCount: 1 };
      }
      if (text.startsWith('SELECT * FROM runtime.relationships')) return { rows: [], rowCount: 0 };
      if (text.startsWith('SELECT * FROM runtime.commitments')) return { rows: [], rowCount: 0 };
      if (text.startsWith('SELECT * FROM runtime.story_threads')) {
        throw new Error('simulated mid-tick failure');
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(advanceTime(ports, 'g', 48)).rejects.toThrow('simulated mid-tick failure');
    expect(writes).toEqual(['clock']);
  });
});
