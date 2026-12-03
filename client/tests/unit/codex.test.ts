import { describe, expect, it, vi } from 'vitest';
import { buildCodexSummary, filterCodexEntries, formatSeasonClock } from '../../src/codex/codexModel';
import { EndingCodexView } from '../../src/components/EndingCodexView';
import { HangoutPanel } from '../../src/components/HangoutPanel';
import { HangoutIdbStore } from '../../src/hangout/hangoutIdb';
import { eventBus } from '../../src/utils/EventBus';
import { getEndingCodex } from '../../src/utils/runtimeApi';
import { createMemoryIdbFactory } from './helpers/memoryIdb';

describe('Season Ending Codex & HangoutPanel (#166 / #167)', () => {
  it('computes codex completion summary and filters by ending kind', () => {
    const summary = buildCodexSummary([
      {
        playerId: 'p1',
        characterId: 'elena',
        endingId: 'elena_lover',
        firstUnlockedAt: '2026-12-03T00:00:00.000Z',
      },
      {
        playerId: 'p1',
        characterId: 'mateo',
        endingId: 'mateo_unmapped_secret',
        firstUnlockedAt: '2026-12-03T00:00:00.000Z',
      },
    ]);

    expect(summary.discoveredCount).toBe(1);
    expect(summary.totalCount).toBe(5);
    expect(summary.completionPercent).toBe(20);
    expect(summary.unmappedDiscoveries).toHaveLength(1);
    expect(summary.countsByKind.friend.discovered).toBe(0);
    expect(filterCodexEntries(summary.entries, 'romance')).toHaveLength(1);
    expect(formatSeasonClock(12)).toBe('DAY 12 / 30');
  });

  it('renders unlocked cards and ??? locked silhouettes in EndingCodexView', async () => {
    const container = document.createElement('div');
    const view = new EndingCodexView(container, {
      currentDay: 14,
      fetchEndings: async () => [
        {
          playerId: 'p1',
          characterId: 'elena',
          endingId: 'elena_friend',
          firstUnlockedAt: '2026-12-03T00:00:00.000Z',
        },
        {
          playerId: 'p1',
          characterId: 'mateo',
          endingId: 'mateo_unmapped_secret',
          firstUnlockedAt: '2026-12-03T00:00:00.000Z',
        },
      ],
    });

    await view.load();
    expect(container.querySelector('.codex-season-clock')?.textContent).toBe('DAY 14 / 30');
    expect(container.querySelectorAll('.codex-grid')[0]?.querySelectorAll('.codex-card.unlocked')).toHaveLength(1);
    expect(container.querySelectorAll('.codex-card.locked')).toHaveLength(4);
    expect(container.querySelector('.codex-unmapped')?.textContent).toContain('mateo_unmapped_secret');
    expect(container.textContent).toContain('Signal Keepers');
    expect(container.textContent).toContain('???');
    view.destroy();
  });

  it('blocks HangoutPanel while an authored dialogue is open', async () => {
    const container = document.createElement('div');
    const idb = new HangoutIdbStore(createMemoryIdbFactory());
    const panel = new HangoutPanel({ container, idb });

    eventBus.emit('dialogue:opened');
    const openedDuringDialogue = await panel.open({
      context: {
        characterId: 'elena',
        characterName: 'Elena',
        characterLore: 'Netrunner.',
        sceneName: 'Bar',
        timeOfDay: 'night',
        posture: 'WARM',
      },
    });
    expect(openedDuringDialogue).toBe(false);

    eventBus.emit('dialogue:closed');
    eventBus.emit('story-thread:urgent');
    const blockedByThread = await panel.open({
      urgentThreadActive: false,
      context: {
        characterId: 'elena',
        characterName: 'Elena',
        characterLore: 'Netrunner.',
        sceneName: 'Bar',
        timeOfDay: 'night',
        posture: 'WARM',
      },
    });
    expect(blockedByThread).toBe(false);

    eventBus.emit('story-thread:cleared');
    const openedAfterDialogue = await panel.open({
      context: {
        characterId: 'elena',
        characterName: 'Elena',
        characterLore: 'Netrunner.',
        sceneName: 'Bar',
        timeOfDay: 'night',
        posture: 'WARM',
      },
    });
    expect(openedAfterDialogue).toBe(true);
    expect(container.classList.contains('open')).toBe(true);
    panel.destroy();
    expect(container.classList.contains('open')).toBe(false);
  });

  it('rejects malformed ending elements in getEndingCodex', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { endings: [{ bad: true }] } }), { status: 200 }),
    );
    await expect(getEndingCodex()).rejects.toThrow('Malformed endings response');
    fetchSpy.mockRestore();
  });
});
