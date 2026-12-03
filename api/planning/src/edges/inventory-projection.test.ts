import type { ItemEvent } from '@las-flores/api-contracts';
import { projectHasItemEdges } from './inventory-projection.js';

describe('projectHasItemEdges (SC-1004)', () => {
  it('projects acquire, give, retire, and consume transitions into has_item edge rows', () => {
    const events: ItemEvent[] = [
      { op: 'acquire', character_id: 'marco', item_id: 'usb_drive', source_scene: 'docks' },
      { op: 'give', character_id: 'marco', recipient_id: 'player', item_id: 'usb_drive', source_scene: 'docks' },
      { op: 'acquire', character_id: 'player', item_id: 'key_card', source_scene: 'office' },
      { op: 'consume', character_id: 'player', item_id: 'key_card', source_scene: 'vault' },
      { op: 'acquire', character_id: 'elena', item_id: 'badge', source_scene: 'hq' },
      { op: 'retire', character_id: 'elena', item_id: 'badge', source_scene: 'epilogue' },
    ];

    const edges = projectHasItemEdges(events);
    expect(edges.map((e) => [e.from_slug, e.to_slug, e.attrs.state])).toEqual([
      ['marco', 'usb_drive', 'retired'],
      ['player', 'usb_drive', 'acquired'],
      ['player', 'key_card', 'consumed'],
      ['elena', 'badge', 'retired'],
    ]);

    expect(() =>
      projectHasItemEdges([{ op: 'give', character_id: 'marco', item_id: 'usb_drive', source_scene: 'docks' }]),
    ).toThrow("give event for 'usb_drive' by 'marco' requires recipient_id");
  });
});
