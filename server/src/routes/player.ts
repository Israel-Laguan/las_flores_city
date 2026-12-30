import express from 'express';
import { RunConflictError } from '@las-flores/api-runtime';
import { queryOLTP } from '@las-flores/infra';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';
import { getCache, setCache, deleteCache } from '@las-flores/infra';
import {
  userStateCacheKey,
  assemblePlayerState,
  performMoveTransaction,
  emitMoveAnalytics,
  performSleepTransaction,
  emitSleepAnalytics,
} from './player-helpers.js';
import { assembleScenePayload } from './location.js';
import { PlayerStateRepository } from '../database/repositories/PlayerStateRepository.js';

export const playerRouter = express.Router();

// GET /player/state - Get current player state (requires auth)
// 1.1.3a: State Assembler + 1.1.3c: Redis Caching
playerRouter.get('/state', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;
    if (!userId) {
      return res.status(401).json({ success: false, error: 'Unauthorized', timestamp: new Date().toISOString() });
    }

    const cacheKey = userStateCacheKey(userId);
    const cached = await getCache(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached, timestamp: new Date().toISOString() });
    }

    const state = await assemblePlayerState(userId);
    if (!state) {
      return res.status(404).json({ success: false, error: 'Player not found', timestamp: new Date().toISOString() });
    }

    await setCache(cacheKey, state, 60);

    res.json({ success: true, data: state, timestamp: new Date().toISOString() });
  } catch (error: any) {
    console.error('Get player state error:', error);
    res.status(500).json({ success: false, error: 'Failed to get player state', timestamp: new Date().toISOString() });
  }
});

// POST /player/move - Move to a new location (requires auth)
// 2.1.1: Request Validation + Access Control
// 2.1.2: Atomic TB Deduction
// 2.1.3: OLAP Event Emission
playerRouter.post('/move', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;
    if (!userId) {
      return res.status(401).json({ success: false, error: 'Unauthorized', timestamp: new Date().toISOString() });
    }
    const { target_location_id } = req.body;

    const locationError = await validateMoveLocation(target_location_id);
    if (locationError) {
      return res.status(locationError.status).json({ ...locationError.body, timestamp: new Date().toISOString() });
    }

    const result = await performMoveTransaction(userId, target_location_id);

    await deleteCache(userStateCacheKey(userId));
    if (result.success) {
      await deleteCache(`user:location:${userId}:${result.from_location_id}`);
      await deleteCache(`user:location:${userId}:${result.to_location_id}`);
    }

    if (!result.success) {
      return res.status(result.error === 'already_here' ? 400 : 403).json(formatMoveError(result.error));
    }

    await emitMoveAnalytics(userId, result);

    const scenePayload = await assembleScenePayload(result.to_location_id, userId);

    res.json({
      success: true,
      data: {
        from_location_id: result.from_location_id,
        to_location_id: result.to_location_id,
        tb_cost: result.tb_cost,
        time_blocks_remaining: result.time_blocks_remaining,
        scene: scenePayload?.scene || null,
        npcs: scenePayload?.npcs || [],
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    if (error instanceof RunConflictError) return sendRunOver(res, error);
    console.error('Move error:', error);
    res.status(500).json({ success: false, error: 'Failed to move player', timestamp: new Date().toISOString() });
  }
});

const sendRunOver = (res: express.Response, { code }: RunConflictError) =>
  res.status(409).json({ success: false, error: code, timestamp: new Date().toISOString() });

async function validateMoveLocation(
  targetLocationId: string
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  if (!targetLocationId) {
    return { status: 400, body: { success: false, error: 'target_location_id is required' } };
  }

  const locationResult = await queryOLTP(
    'SELECT id, name, metadata FROM scenes WHERE id = $1',
    [targetLocationId]
  );

  if (locationResult.rows.length === 0) {
    return { status: 404, body: { success: false, error: 'Location not found' } };
  }

  const metadata = locationResult.rows[0].metadata as Record<string, any> | null;
  if (metadata?.locked) {
    const reason = metadata.lock_reason || 'This location is currently inaccessible.';
    return {
      status: 403,
      body: { success: false, error: 'location_locked', reason },
    };
  }

  return null;
}

function formatMoveError(error: 'already_here' | 'exhausted') {
  if (error === 'already_here') {
    return { success: false, error: 'You are already at this location.' };
  }
  return { success: false, error: 'exhausted', reason: 'You are too exhausted to move. You need to sleep.' };
}

// POST /player/sleep { day } - End `day` and start the next one (requires auth)
// `day` is the day the player sees: a repeated or parallel request for a day that is already over charges nothing.
// 2.2.2a: Location Verification
// 2.2.2b: Atomic Reset & Date Increment
// 2.2.2c: Redis Invalidation
// 2.2.3a: Rent Deduction
// 2.2.3b: Overdraft Handling
// 2.2.3c: Banking Ledger Logging
// 2.2.4a: OLAP Event Logging
playerRouter.post('/sleep', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;
    if (!userId) {
      return res.status(401).json({ success: false, error: 'Unauthorized', timestamp: new Date().toISOString() });
    }

    const { day } = req.body ?? {};
    if (!Number.isInteger(day)) {
      return res.status(400).json({ success: false, error: 'day is required', timestamp: new Date().toISOString() });
    }

    const sleepLocationError = await checkSleepLocation(userId);
    if (sleepLocationError) {
      return res.status(sleepLocationError.status).json({ ...sleepLocationError.body, timestamp: new Date().toISOString() });
    }

    const result = await performSleepTransaction(userId, day);
    if (!result) {
      return res.status(409).json({ success: false, error: 'day_mismatch', timestamp: new Date().toISOString() });
    }

    await deleteCache(userStateCacheKey(userId));
    if (!result.already_slept) await emitSleepAnalytics(userId, result);

    res.json({ success: true, data: result, timestamp: new Date().toISOString() });
  } catch (error: any) {
    if (error instanceof RunConflictError) return sendRunOver(res, error);
    console.error('Sleep error:', error);
    res.status(500).json({ success: false, error: 'Failed to sleep', timestamp: new Date().toISOString() });
  }
});

async function checkSleepLocation(
  userId: string
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const locationRow = await PlayerStateRepository.getCurrentLocation(userId);

  if (!locationRow) {
    return { status: 404, body: { success: false, error: 'Player not found' } };
  }

  if (!locationRow.current_location_id) {
    return {
      status: 403,
      body: { success: false, error: 'You cannot sleep here. Return to your apartment.' },
    };
  }

  const sceneResult = await queryOLTP(
    'SELECT metadata FROM scenes WHERE id = $1',
    [locationRow.current_location_id]
  );

  const sceneMetadata = sceneResult.rows[0]?.metadata as Record<string, any> | null;
  if (!sceneMetadata?.is_sleep_location) {
    return {
      status: 403,
      body: { success: false, error: 'You cannot sleep here. Return to your apartment.' },
    };
  }

  return null;
}
