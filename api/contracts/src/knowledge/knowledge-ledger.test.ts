import { FACT_ISSUE_CODES, validateFactDef } from './knowledge-ledger.js';

describe('validateFactDef (SC-1001)', () => {
  it('accepts a valid fact definition with optional owner and story_beat', () => {
    expect(
      validateFactDef({
        fact_id: 'daniel_death_not_accident',
        summary: 'Daniel was murdered at the docks.',
        owner_character_id: 'sofia',
        story_beat: 'beat_docks_reveal',
      }).valid,
    ).toBe(true);
  });

  it('rejects non-object, bad fact_id, empty summary, bad owner, and bad story_beat', () => {
    expect(validateFactDef(null).issues[0]?.code).toBe(FACT_ISSUE_CODES.FACT_NOT_OBJECT);

    const res = validateFactDef({
      fact_id: '1bad',
      summary: '   ',
      owner_character_id: 'bad owner',
      story_beat: '',
    });
    expect(res.valid).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual([
      FACT_ISSUE_CODES.FACT_ID_INVALID,
      FACT_ISSUE_CODES.FACT_SUMMARY_MISSING,
      FACT_ISSUE_CODES.FACT_OWNER_INVALID,
      FACT_ISSUE_CODES.FACT_STORY_BEAT_INVALID,
    ]);
  });
});
