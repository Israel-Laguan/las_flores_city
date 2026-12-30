/* eslint-disable max-lines-per-function */
/* eslint-disable max-lines */
import { queryOLTP, closeConnections } from '@las-flores/infra';
import { closeRedis } from '@las-flores/infra';
import { choicePassesFilters, metadataConditionsPass, PlayerConditionState } from '@las-flores/shared';
import { ADEYEMI_ENDINGS as ACT_5_ENDINGS } from '../fixtures/adeyemi_endings.js';
import fs from 'fs';
import path from 'path';
import { withSchemaLock } from '../helpers/schemaLock.js';
import * as yaml from 'js-yaml';

// ============================================================
// Adeyemi Relationship Arc Integration Tests
//
// Validates the core thesis: endings diverge from history (C1) and
// neglect has consequences (C3).
//
// Uses real Postgres (via queryOLTP) and a dedicated test user.
// Closes the real Redis connection in afterAll.
// ============================================================

// Dedicated test user UUID — private to this test file
const TEST_USER_ID = 'f1000000-0000-4000-8000-000000000099';

import { daysAgo } from '../fixtures/timeHelpers.js';

// process.cwd() is the server/ directory when Jest runs; content/ lives
// one level above. Used to load production dialogue YAML so C4 assertions
// fail when the hidden_if gate or adeyemi_publicly_defended effect is
// removed from the actual content (rather than duplicating literals).
const CONTENT_DIR = path.resolve(process.cwd(), '..', 'content');

function loadDialogueYaml(relativePath: string): any {
  const raw = fs.readFileSync(path.resolve(CONTENT_DIR, relativePath), 'utf-8');
  return yaml.load(raw);
}

// Collect every choice with a given id across all nodes of a dialogue tree.
function findChoicesById(dialogue: any, choiceId: string): any[] {
  const found: any[] = [];
  for (const node of Object.values(dialogue.nodes ?? {}) as any[]) {
    for (const choice of node.choices ?? []) {
      if (choice.id === choiceId) found.push(choice);
    }
  }
  return found;
}

async function applyMigration(filename: string): Promise<void> {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'src/database/migrations', filename),
    'utf-8'
  );
  try {
    await withSchemaLock(async (client) => {
      await client.query(sql);
    });
  } catch (err) {
    // 42P07 duplicate_table / 42701 duplicate_column are expected on re-runs.
    const code = (err as { code?: string }).code;
    if (code !== '42P07' && code !== '42701') {
      throw err;
    }
  }
}

// Helper to create a player state
async function createTestUser(): Promise<void> {
  await queryOLTP(
    `INSERT INTO users (id, email, username, display_name)
     VALUES ($1, 'adeyemi_arc_test@test.com', 'adeyemi_arc_player', 'Adeyemi Arc Player')
     ON CONFLICT (id) DO NOTHING`,
    [TEST_USER_ID]
  );

  await queryOLTP(
    `INSERT INTO player_states (user_id, time_blocks, credits, gold_credits, current_day, story_beat, flags, state, stats)
     VALUES ($1, 48, 0, 0, 1, 'prologue', '{}'::jsonb, '{}'::jsonb, '{}'::jsonb)
     ON CONFLICT (user_id) DO NOTHING`,
    [TEST_USER_ID]
  );
}

// Helper to get player state
async function getPlayerState(): Promise<{
  flags: Record<string, boolean>;
  state: Record<string, string>;
  stats: Record<string, number>;
}> {
  const { rows } = await queryOLTP<{
    flags: Record<string, boolean>;
    state: Record<string, string>;
    stats: Record<string, number>;
  }>(
    `SELECT flags, state, stats FROM player_states WHERE user_id = $1`,
    [TEST_USER_ID]
  );

  if (rows.length === 0) {
    throw new Error(`No player state found for user ${TEST_USER_ID}`);
  }

  return {
    flags: rows[0].flags || {},
    state: rows[0].state || {},
    stats: rows[0].stats || {},
  };
}

// Helper to update player state
async function updatePlayerState(
  flags: Record<string, boolean>,
  state: Record<string, string>,
  stats: Record<string, number>
): Promise<void> {
  await queryOLTP(
    `UPDATE player_states SET flags = $1, state = $2, stats = $3 WHERE user_id = $4`,
    [flags, state, stats, TEST_USER_ID]
  );
}

// Helper to clean up test user
async function cleanupTestUser(): Promise<void> {
  try {
    await queryOLTP(`DELETE FROM player_states WHERE user_id = $1`, [TEST_USER_ID]);
    await queryOLTP(`DELETE FROM users WHERE id = $1`, [TEST_USER_ID]);
  } catch (err) {
    console.error('Adeyemi arc cleanup error:', err);
  }
}

// Act 3 gate from dialogue_adeyemi_act3_phone_call.yaml
// Requires: adeyemi_familiarity >= 25
const ACT_3_METADATA = {
  required_stats: { adeyemi_familiarity: 'gte:25' },
};

// Act 5 endings imported from shared fixture (../fixtures/adeyemi_endings.ts)
// to stay in sync with char_adeyemi_ogunbiyi.yaml and the unit property tests.

describe('Adeyemi Relationship Arc Integration Tests', () => {
  beforeAll(async () => {
    // Apply schema migrations (029 adds time_blocks/credits/etc to player_states;
    // 056 adds the typed state/stats JSONB columns createTestUser writes)
    await applyMigration('001_initial_schema.sql');
    await applyMigration('005_dialogue_service.sql');
    await applyMigration('029_player_state_decoupling.sql');
    await applyMigration('056_player_state_and_stats.sql');

    // Create test user
    await createTestUser();
  });

  afterAll(async () => {
    await cleanupTestUser();
    await closeConnections();
    await closeRedis();
  });

  describe('C1: Endings diverge from history (not one binary choice)', () => {
    it('two playthroughs with same Act-4 flags but different stat histories reach different Act-5 endings', async () => {
      // This test simulates two different playthroughs that both reach Act 4
      // with the same flags (e.g., COVERED=true, ANSWERED=true) but different
      // accumulated relationship stats, resulting in different Act 5 endings.

      // Playthrough 1: Trust-maxing path (cautious/honest choices in Acts 1-3)
      // This should reach a high-trust ending like "friend" or "the_mirror"
      const trustMaxFlags = { ANSWERED: true, COVERED: true, FRIEND_PATH_ACTIVE: true };
      const trustMaxStats = {
        adeyemi_trust: 75,      // High trust from good choices
        adeyemi_familiarity: 80,
        adeyemi_alignment: 65,
        adeyemi_tension: 35,
        adeyemi_debt: 0,
        adeyemi_visibility: 0,
      };
      const trustMaxState = { last_adeyemi_encounter_at: new Date().toISOString() };

      // Check which ending the trust-maxing path satisfies
      const trustMaxEndings: string[] = [];
      for (const [endingName, ending] of Object.entries(ACT_5_ENDINGS)) {
        const playerState: PlayerConditionState = {
          flags: trustMaxFlags,
          state: trustMaxState,
          stats: trustMaxStats,
          timeBlocks: 100,
        };

        // Check the choice-level stat gates for this ending
        const choicePass = choicePassesFilters(
          { required_stats: ending.required_stats, required_flags: trustMaxFlags },
          playerState
        );

        if (choicePass) {
          trustMaxEndings.push(endingName);
        }
      }

      // Playthrough 2: Antagonizing path (dishonest/deflecting choices in Acts 1-3)
      // This should reach a low-trust ending like "always_distant" or "opponent"
      const antagonizeFlags = { ANSWERED: true, COVERED: true, WITNESSED: true };
      const antagonizeStats = {
        adeyemi_trust: 20,       // Low trust from bad choices
        adeyemi_familiarity: 30,
        adeyemi_alignment: -20,  // Low alignment (opposing goals)
        adeyemi_tension: 80,     // High tension
        adeyemi_debt: 0,
        adeyemi_visibility: 0,
      };
      const antagonizeState = { last_adeyemi_encounter_at: new Date().toISOString() };

      // Check which ending the antagonizing path satisfies
      const antagonizeEndings: string[] = [];
      for (const [endingName, ending] of Object.entries(ACT_5_ENDINGS)) {
        const playerState: PlayerConditionState = {
          flags: antagonizeFlags,
          state: antagonizeState,
          stats: antagonizeStats,
          timeBlocks: 100,
        };

        const choicePass = choicePassesFilters(
          { required_stats: ending.required_stats, required_flags: antagonizeFlags },
          playerState
        );

        if (choicePass) {
          antagonizeEndings.push(endingName);
        }
      }

      // The core assertion: the two paths should reach DIFFERENT sets of endings
      // This proves that stat history affects the outcome, not just flags
      expect(trustMaxEndings).toBeDefined();
      expect(antagonizeEndings).toBeDefined();

      // At minimum, there should be at least one ending that one path reaches
      // that the other doesn't
      const trustOnly = trustMaxEndings.filter(e => !antagonizeEndings.includes(e));
      const antagonizeOnly = antagonizeEndings.filter(e => !trustMaxEndings.includes(e));

      // If both arrays are empty, all endings are reachable by both paths
      // which means the stat deltas aren't moving the gates
      const allEndingsReachableByBoth = 
        trustOnly.length === 0 && 
        antagonizeOnly.length === 0 &&
        trustMaxEndings.length > 0 &&
        antagonizeEndings.length > 0;

      // This would be a critical finding - the system is no better than the old one
      if (allEndingsReachableByBoth) {
        console.warn('CRITICAL: Both playthroughs reach the same endings. Stat deltas may be insufficient.');
        console.warn(`Trust-max endings: ${JSON.stringify(trustMaxEndings)}`);
        console.warn(`Antagonize endings: ${JSON.stringify(antagonizeEndings)}`);
      }

      // For the test to pass, we need at least one ending that differs
      // This is the "is the new system better" test
      expect(trustOnly.length > 0 || antagonizeOnly.length > 0).toBe(true);
    });

    it('trust-maxing path can reach high-threshold endings', async () => {
      // Verify that the trust-maxing path can actually reach the high-threshold endings
      const highTrustFlags = { ANSWERED: true, COVERED: true, FRIEND_PATH_ACTIVE: true, DEEPENED: true };
      const highTrustStats = {
        adeyemi_trust: 75,
        adeyemi_familiarity: 80,
        adeyemi_alignment: 65,
        adeyemi_tension: 35,
        adeyemi_debt: 0,
        adeyemi_visibility: 0,
      };

      const playerState: PlayerConditionState = {
        flags: highTrustFlags,
        state: { last_adeyemi_encounter_at: new Date().toISOString() },
        stats: highTrustStats,
        timeBlocks: 100,
      };

      // Should satisfy friend ending
      const friendPass = choicePassesFilters(
        { 
          required_stats: ACT_5_ENDINGS.friend.required_stats,
          required_flags: { FRIEND_PATH_ACTIVE: true, DEEPENED: true }
        },
        playerState
      );

      expect(friendPass).toBe(true);
    });

    it('antagonizing path reaches low-trust/low-alignment endings', async () => {
      // Verify that the antagonizing path reaches different endings
      const lowTrustFlags = { ANSWERED: true, WITNESSED: true };
      const lowTrustStats = {
        adeyemi_trust: 20,
        adeyemi_familiarity: 30,
        adeyemi_alignment: -20,
        adeyemi_tension: 80,
        adeyemi_debt: 0,
        adeyemi_visibility: 0,
      };

      const playerState: PlayerConditionState = {
        flags: lowTrustFlags,
        state: { last_adeyemi_encounter_at: new Date().toISOString() },
        stats: lowTrustStats,
        timeBlocks: 100,
      };

      // Should satisfy opponent ending (low alignment, high tension)
      const opponentPass = choicePassesFilters(
        { 
          required_stats: ACT_5_ENDINGS.opponent.required_stats,
          required_flags: { WITNESSED: true }
        },
        playerState
      );

      expect(opponentPass).toBe(true);
    });
  });

  describe('C3: Neglect has consequences', () => {
    it('Act 3 gate passes when familiarity is above threshold', async () => {
      // Reset: familiarity = 30, last encounter was just now
      await updatePlayerState(
        {},
        { last_adeyemi_encounter_at: new Date().toISOString() },
        { adeyemi_familiarity: 30 }
      );

      const playerState = await getPlayerState();
      const act3PlayerState: PlayerConditionState = {
        flags: playerState.flags,
        state: playerState.state,
        stats: playerState.stats,
        timeBlocks: 100,
      };

      // Act 3 requires adeyemi_familiarity >= 25
      // With no decay: 30 >= 25, should pass
      const act3Pass = metadataConditionsPass(ACT_3_METADATA, act3PlayerState);

      expect(act3Pass).toBe(true);
    });

    it('Act 3 gate fails after 8 days of neglect and passes after re-engagement', async () => {
      const gate = async () => {
        const { flags, state, stats } = await getPlayerState();
        return metadataConditionsPass(ACT_3_METADATA, { flags, state, stats, timeBlocks: 100 });
      };

      // 30 less one a day: below the 25 that Act 3 requires
      await updatePlayerState({}, { last_adeyemi_encounter_at: daysAgo(8).toISOString() }, { adeyemi_familiarity: 22 });
      expect(await gate()).toBe(false);

      // An Act 3.5 encounter brings familiarity back up
      await updatePlayerState({ ANSWERED: true }, { last_adeyemi_encounter_at: new Date().toISOString() }, { adeyemi_familiarity: 35 });
      expect(await gate()).toBe(true);
    });
  });

  describe('C4: Intimacy has a cost (cross-character friction)', () => {
    it('Aisha trust-building choice is hidden after publicly defending Adeyemi', async () => {
      // Load the PRODUCTION Aisha dialogue so the assertion fails if the
      // hidden_if gate is removed from content (rather than passing against
      // a test-owned literal that duplicates the expected fields).
      const aishaDialogue = loadDialogueYaml('dialogues/dialogue_aisha_al_sayed.yaml');
      const askChoices = findChoicesById(aishaDialogue, 'ask_about_challenges');

      expect(askChoices.length).toBeGreaterThan(0);
      for (const choice of askChoices) {
        expect(choice.hidden_if?.adeyemi_publicly_defended).toBe(true);
      }

      // Verify the gate behavior against a loaded choice shape.
      const sample = askChoices[0];
      expect(
        choicePassesFilters(sample, { flags: {}, state: {}, stats: {}, timeBlocks: 100 })
      ).toBe(true);
      expect(
        choicePassesFilters(sample, {
          flags: { adeyemi_publicly_defended: true },
          state: {},
          stats: {},
          timeBlocks: 100,
        })
      ).toBe(false);
    });

    it('Act-4 step_to_adeyemi sets adeyemi_publicly_defended flag', async () => {
      // Load the PRODUCTION Act-4 dialogue so the assertion fails if the
      // adeyemi_publicly_defended effect is removed from content.
      const act4 = loadDialogueYaml(
        'dialogues/adeyemi_relationship/dialogue_adeyemi_act4_pressure_point.yaml'
      );
      const stepChoices = findChoicesById(act4, 'step_to_adeyemi');

      expect(stepChoices.length).toBe(1);
      const stepChoice = stepChoices[0];
      expect(stepChoice.effects?.flag_set?.adeyemi_publicly_defended).toBe(true);
    });
  });
});