// api/runtime/src/resolve/scene.ts
// SC-312: runtime consumer of a compiled scene artifact (SC-S13 / SC-402 shape).
// Reads the player's flags (read-only) and selects + applies the active layers with the
// shared contracts engine — runtime never sorts layers or re-checks conflicts.

import { resolveSceneForPlayer, type ComposedScene, type PlayerScene, type ResolvedScene } from '@las-flores/api-contracts';
import type { FlagStateRepository } from '../flags.js';

/** Extracts a `slot_id -> character_slug` map of cast assignments for scene pinning (SC-507). */
export function extractPinnedCast(scene: ComposedScene): Record<string, string> {
  const pinned: Record<string, string> = {};
  for (const slot of scene.role_slots) {
    if (slot.cast !== null) pinned[slot.slot_id] = slot.cast;
  }
  return pinned;
}

/** Applies a previously pinned cast onto a resolved scene's role_slots (SC-507). */
export function applyPinnedCast(scene: ComposedScene, pinnedCast: Readonly<Record<string, string>>): ComposedScene {
  return {
    ...scene,
    role_slots: scene.role_slots.map((slot) =>
      Object.hasOwn(pinnedCast, slot.slot_id) ? { ...slot, cast: pinnedCast[slot.slot_id] } : slot,
    ),
  };
}

/**
 * Resolves the player-visible scene from a compiled artifact.
 *
 * Reads the player's true flags via the repository and delegates
 * to the shared contracts `resolveSceneForPlayer`. Runtime never
 * sorts layers or re-checks conflicts.
 *
 * @param artifact - Compiled scene artifact (ResolvedScene)
 * @param playerId - Player identifier
 * @param flags - Repository providing the player's flag state
 * @returns PlayerScene with composed scene, active layers, and issues
 */
export async function resolvePlayerScene(
  artifact: ResolvedScene,
  playerId: string,
  flags: Pick<FlagStateRepository, 'getTrueFlags'>,
): Promise<PlayerScene> {
  return resolveSceneForPlayer(artifact, await flags.getTrueFlags(playerId));
}
