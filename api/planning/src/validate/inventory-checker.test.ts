import { checkInventoryConsistency, INVENTORY_ISSUE_CODES } from './inventory-checker.js';

describe('checkInventoryConsistency (SC-1005 / SC-S9 S-A..S-E)', () => {
  it('S-A: acquire -> use is clean', () => {
    const res = checkInventoryConsistency([
      { op: 'acquire', character_id: 'player', item_id: 'usb_drive', source_scene: 'docks' },
      { op: 'use', character_id: 'player', item_id: 'usb_drive', source_scene: 'office' },
    ]);
    expect(res.valid).toBe(true);
    expect(res.issues).toEqual([]);
  });

  it('S-B: use before acquire is an error', () => {
    const res = checkInventoryConsistency([
      { op: 'use', character_id: 'player', item_id: 'usb_drive', source_scene: 'office' },
    ]);
    expect(res.valid).toBe(false);
    expect(res.issues[0]?.code).toBe(INVENTORY_ISSUE_CODES.INVENTORY_NEVER_ACQUIRED);
  });

  it('S-C: consumed item cannot be reused without re-acquisition', () => {
    const res = checkInventoryConsistency([
      { op: 'acquire', character_id: 'player', item_id: 'key_card', source_scene: 'office' },
      { op: 'consume', character_id: 'player', item_id: 'key_card', source_scene: 'vault' },
      { op: 'use', character_id: 'player', item_id: 'key_card', source_scene: 'vault' },
    ]);
    expect(res.valid).toBe(false);
    expect(res.issues[0]?.code).toBe(INVENTORY_ISSUE_CODES.INVENTORY_UNAVAILABLE_STATE);
  });

  it('S-D: NPC giving an unheld item is an error', () => {
    const res = checkInventoryConsistency([
      { op: 'give', character_id: 'marco', recipient_id: 'player', item_id: 'usb_drive', source_scene: 'docks' },
    ]);
    expect(res.valid).toBe(false);
    expect(res.issues[0]?.code).toBe(INVENTORY_ISSUE_CODES.INVENTORY_NEVER_ACQUIRED);
  });

  it('S-E: duplicate acquire emits a non-blocking hint', () => {
    const res = checkInventoryConsistency([
      { op: 'acquire', character_id: 'player', item_id: 'usb_drive', source_scene: 'docks' },
      { op: 'acquire', character_id: 'player', item_id: 'usb_drive', source_scene: 'docks' },
    ]);
    expect(res.valid).toBe(true);
    expect(res.issues[0]?.code).toBe(INVENTORY_ISSUE_CODES.INVENTORY_ALREADY_HELD);
    expect(res.issues[0]?.severity).toBe('hint');
  });

  it('flags give without recipient_id as an error', () => {
    const res = checkInventoryConsistency([
      { op: 'acquire', character_id: 'marco', item_id: 'usb_drive', source_scene: 'docks' },
      { op: 'give', character_id: 'marco', item_id: 'usb_drive', source_scene: 'docks' },
    ]);
    expect(res.valid).toBe(false);
    expect(res.issues[0]?.code).toBe(INVENTORY_ISSUE_CODES.INVENTORY_GIVE_MISSING_RECIPIENT);
  });

  it('allows recipient to use an item after give and flags lose/retire on unheld items', () => {
    const ok = checkInventoryConsistency([
      { op: 'acquire', character_id: 'marco', item_id: 'usb_drive', source_scene: 'docks' },
      { op: 'give', character_id: 'marco', recipient_id: 'player', item_id: 'usb_drive', source_scene: 'docks' },
      { op: 'use', character_id: 'player', item_id: 'usb_drive', source_scene: 'office' },
      { op: 'retire', character_id: 'player', item_id: 'usb_drive', source_scene: 'epilogue' },
    ]);
    expect(ok.valid).toBe(true);

    const badLose = checkInventoryConsistency([
      { op: 'lose', character_id: 'player', item_id: 'usb_drive', source_scene: 'docks' },
    ]);
    expect(badLose.valid).toBe(false);
    expect(badLose.issues[0]?.code).toBe(INVENTORY_ISSUE_CODES.INVENTORY_LOSE_UNHELD);
  });
});
