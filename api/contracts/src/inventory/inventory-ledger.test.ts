import { ITEM_EVENT_ISSUE_CODES, validateItemEvent } from './inventory-ledger.js';

describe('validateItemEvent (SC-1004)', () => {
  it('accepts valid acquire and give events', () => {
    expect(
      validateItemEvent({
        op: 'acquire',
        character_id: 'player',
        item_id: 'usb_drive',
        source_scene: 'docks_meet',
      }).valid,
    ).toBe(true);

    expect(
      validateItemEvent({
        op: 'give',
        character_id: 'marco',
        recipient_id: 'player',
        item_id: 'usb_drive',
        source_scene: 'docks_meet',
      }).valid,
    ).toBe(true);
  });

  it('rejects invalid op, slugs, and missing recipient_id on give', () => {
    expect(validateItemEvent(42).issues[0]?.code).toBe(ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_NOT_OBJECT);

    const res = validateItemEvent({
      op: 'give',
      character_id: '1bad',
      item_id: '',
      source_scene: 'bad scene',
    });
    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual([
      ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_CHARACTER_INVALID,
      ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_ITEM_INVALID,
      ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_SCENE_INVALID,
      ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_RECIPIENT_INVALID,
    ]);

    const badGiveAndBeat = validateItemEvent({
      op: 'give',
      character_id: 'marco',
      recipient_id: 'marco',
      item_id: 'usb_drive',
      source_scene: 'docks',
      story_beat: '1bad beat',
    });
    expect(badGiveAndBeat.valid).toBe(false);
    expect(badGiveAndBeat.issues.map((i) => i.code)).toEqual([
      ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_SELF_GIVE,
      ITEM_EVENT_ISSUE_CODES.ITEM_EVENT_STORY_BEAT_INVALID,
    ]);
  });
});
