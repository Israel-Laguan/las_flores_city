import { describe, expect, test } from '@jest/globals';
import { InMemoryStoryThreadStore } from './in-memory.js';
import { interruptingThreads, threadEvents } from './inbox.js';
import type { StoryThread } from './ports.js';

const th = (id: string, o: Partial<StoryThread> = {}): StoryThread => ({ gameId: 'g', threadId: id, state: 'ACTIVE', clock: 0, canInterrupt: true, metadata: {}, updatedDay: 1, ...o });

describe('inbox', () => {
  test('events only for threads entering ESCALATING/CRITICAL/FAILED', () => {
    const ev = threadEvents([th('a'), th('b', { state: 'ESCALATING' })], [th('a', { state: 'ESCALATING', clock: 50 }), th('b', { state: 'ESCALATING', clock: 60 })], 3);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ eventType: 'thread_escalating', characterId: 'a', createdDay: 3 });
  });
  test('events for ESCALATING, CRITICAL and FAILED transitions; empty characterId falls back to the thread id', () => {
    const ev = threadEvents(
      [th('a'), th('b', { state: 'ESCALATING' }), th('c', { state: 'CRITICAL' })],
      [th('a', { state: 'ESCALATING', metadata: { characterId: '' } }), th('b', { state: 'CRITICAL' }), th('c', { state: 'FAILED', metadata: { characterId: 'zed' } })], 3);
    expect(ev.map((e) => [e.eventType, e.characterId])).toEqual([['thread_escalating', 'a'], ['thread_critical', 'b'], ['thread_failed', 'zed']]);
  });
  test('interrupting threads: can_interrupt and ESCALATING/CRITICAL only', async () => {
    const s = new InMemoryStoryThreadStore();
    await s.put(th('a', { state: 'ESCALATING' }));
    await s.put(th('b', { state: 'ACTIVE' }));
    await s.put(th('c', { state: 'CRITICAL', canInterrupt: false }));
    await s.put(th('d', { state: 'CRITICAL' }));
    expect((await interruptingThreads(s, 'g')).map((t) => t.threadId)).toEqual(['a', 'd']);
  });
});
