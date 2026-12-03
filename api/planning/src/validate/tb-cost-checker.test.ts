import type { DialogueDef } from '@las-flores/api-contracts';
import { checkDialogueTbCost, extractProseDurationMinutes, TB_COST_ISSUE_CODES } from './tb-cost-checker.js';

describe('tb-cost-checker (SC-1006 / SC-1007)', () => {
  it('extracts numeric elapsed durations and ignores time-of-day or backstory references', () => {
    expect(extractProseDurationMinutes('Three hours later, the rain stopped.')).toBe(180);
    expect(extractProseDurationMinutes('The next morning, Sofia called.')).toBe(720);
    expect(extractProseDurationMinutes('At sunset, 3 days ago, we met.')).toBeNull();
  });

  it('warns on prose-vs-TB mismatch and errors on negative time_block_cost (cycle-safe)', async () => {
    const dlg: DialogueDef = {
      schema_version: 1,
      slug: 'docks_talk',
      title: 'Docks Talk',
      start_node_id: 'n1',
      nodes: {
        n1: {
          id: 'n1',
          type: 'character',
          text: 'Let us wait here.',
          choices: [
            { id: 'c1', text: 'Wait', next_node_id: 'n2', time_block_cost: 1 },
            { id: 'c_bad', text: 'Bad', next_node_id: 'n2', time_block_cost: -2 },
          ],
        },
        n2: {
          id: 'n2',
          type: 'narrator',
          text: 'Three hours passed in silence.',
          choices: [{ id: 'loop', text: 'Loop', next_node_id: 'n1', time_block_cost: 0 }],
        },
      },
    };

    const res = await checkDialogueTbCost(dlg);
    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => [i.code, i.severity])).toEqual([
      [TB_COST_ISSUE_CODES.TB_PROSE_MISMATCH, 'warning'],
      [TB_COST_ISSUE_CODES.TB_COST_INVALID, 'error'],
    ]);
  });

  it('surfaces SC-1007 assist as hint-only and degrades gracefully on error', async () => {
    const dlg: DialogueDef = {
      schema_version: 1,
      slug: 'sofia_verify',
      title: 'Verify',
      start_node_id: 'n1',
      nodes: {
        n1: { id: 'n1', type: 'narrator', text: 'Begin.', choices: [{ id: 'c1', text: 'Work', next_node_id: 'n2', time_block_cost: 6 }] },
        n2: { id: 'n2', type: 'narrator', text: 'Over the next few days, you verify the files.', is_end: true },
      },
    };

    const hinted = await checkDialogueTbCost(dlg, { assist: { extractElapsedMinutes: async () => 2880 } });
    expect(hinted.valid).toBe(true);
    expect(hinted.issues[0]?.code).toBe(TB_COST_ISSUE_CODES.TB_PROSE_LLM_HINT);
    expect(hinted.issues[0]?.severity).toBe('hint');

    const degraded = await checkDialogueTbCost(dlg, {
      assist: { extractElapsedMinutes: async () => { throw new Error('LLM offline'); } },
    });
    expect(degraded.valid).toBe(true);
    expect(degraded.issues).toEqual([]);
  });

  it('flags 0-TB transitions with large elapsed-time prose and handles malformed dialogues safely', async () => {
    const zeroTbDlg: DialogueDef = {
      schema_version: 1,
      slug: 'zero_tb',
      title: 'Zero TB',
      start_node_id: 'n1',
      nodes: {
        n1: { id: 'n1', type: 'narrator', text: 'Start.', choices: [{ id: 'c1', text: 'Wait', next_node_id: 'n2' }] },
        n2: { id: 'n2', type: 'narrator', text: 'Three hours passed.', is_end: true },
      },
    };
    const res = await checkDialogueTbCost(zeroTbDlg);
    expect(res.issues.map((i) => i.code)).toEqual([TB_COST_ISSUE_CODES.TB_PROSE_MISMATCH]);

    const malformed = await checkDialogueTbCost({} as unknown as DialogueDef);
    expect(malformed.valid).toBe(true);
    expect(malformed.issues).toEqual([]);
  });
});
