// api/runtime/src/benchmark/serving-benchmark.ts
// SC-508: Deterministic in-memory serving benchmark for scene & dialogue resolution.

import { createHash } from 'node:crypto';
import {
  DIALOGUE_SCHEMA_VERSION,
  createSceneDef,
  flag,
  sceneArtifactPayloadToJSON,
  stringifyDialogueArtifact,
  toComposedScene,
  type Artifact,
  type DialogueDef,
  type StoredArtifact,
} from '@las-flores/api-contracts';
import { inMemoryWorld } from '../effects/in-memory.js';
import { InMemoryArtifactReader, InMemoryRevisionManifestReader } from '../resolve/in-memory.js';
import { RevisionScopedLookup } from '../resolve/lookup.js';
import { createDialogueChoiceHandler, createDialogueHandler } from '../serve/dialogues.js';
import { createSceneHandler } from '../serve/scenes.js';
import {
  InMemoryDialogueProgressRepository,
  InMemoryGameFlagRepository,
  InMemoryGameRepository,
  InMemoryResolutionRepository,
} from '../state/in-memory.js';
import { InMemoryTelemetrySink, type LatencySummary } from '../telemetry/metrics.js';

export interface ServingBenchmarkOptions {
  warmup?: number;
  iterations?: number;
}

export interface ServingBenchmarkResult {
  iterations: number;
  sceneResolve: LatencySummary;
  dialogueResolve: LatencySummary;
  dialogueChoice: LatencySummary;
  telemetryCount: number;
}

function makeStored(type: Artifact['artifact_type'], name: string, payload: string): StoredArtifact {
  const id = createHash('sha256').update(payload).digest('hex');
  return {
    artifact: {
      artifact_id: id,
      artifact_type: type,
      content_hash: id,
      manifest_version: 1,
      name,
      created_at: '2026-01-01T00:00:00.000Z',
      size_bytes: Buffer.byteLength(payload, 'utf8'),
      dependencies: [],
    },
    payload,
  };
}

export async function runServingBenchmark(
  options: ServingBenchmarkOptions = {},
): Promise<ServingBenchmarkResult> {
  const warmup = options.warmup ?? 3;
  const iterations = options.iterations ?? 30;
  if (!Number.isSafeInteger(warmup) || warmup < 0) {
    throw new RangeError(`warmup must be a non-negative safe integer, got ${warmup}`);
  }
  if (!Number.isSafeInteger(iterations) || iterations < 1) {
    throw new RangeError(`iterations must be a positive safe integer, got ${iterations}`);
  }
  const revId = '11111111-1111-4111-8111-111111111111';

  const scene = {
    scene_slug: 'bench_scene',
    base: toComposedScene(
      createSceneDef({
        id: 'c3000000-0000-4000-8000-000000000003',
        slug: 'bench_scene',
        title: 'Benchmark Scene',
        description: 'D',
        location: 'a1b2c3d4-e5f6-7890-abcd-ef1234567001',
        weather: 'clear',
      }),
    ),
    layers: [
      {
        slug: 'rainy',
        priority: 1,
        availability: flag('f1', true),
        ops: [{ op: 'set_weather' as const, weather: 'rain' as const }],
      },
    ],
    flags: ['f1'],
    issues: [],
  };
  const dialogue: DialogueDef = {
    schema_version: DIALOGUE_SCHEMA_VERSION,
    slug: 'bench_dlg',
    title: 'Bench Dialogue',
    start_node_id: 'n1',
    nodes: {
      n1: {
        id: 'n1',
        type: 'character',
        speaker_id: 'camila',
        text: 'Ping',
        choices: [{ id: 'c1', text: 'Pong', next_node_id: 'n1', effects: { flag_set: { f1: true } } }],
      },
    },
  };

  const sceneArt = makeStored('scene', 'bench_scene', JSON.stringify(sceneArtifactPayloadToJSON({ scene, district_weather: 'clear' })));
  const dlgArt = makeStored('dialogue', 'bench_dlg', stringifyDialogueArtifact({ dialogue, flags: ['f1'] }));

  const artifacts = new InMemoryArtifactReader();
  artifacts.add(sceneArt);
  artifacts.add(dlgArt);
  const revisions = new InMemoryRevisionManifestReader();
  revisions.add(revId, [sceneArt, dlgArt]);

  const games = new InMemoryGameRepository();
  const flags = new InMemoryGameFlagRepository(games);
  const progress = new InMemoryDialogueProgressRepository(games);
  const resolutions = new InMemoryResolutionRepository(games);
  const world = inMemoryWorld();
  const lookup = new RevisionScopedLookup({ revisions, artifacts });
  const telemetry = new InMemoryTelemetrySink();

  const sceneHandler = createSceneHandler({ games, flags, threads: world.threads, lookup, resolutions, telemetry });
  const dlgHandler = createDialogueHandler({ games, flags, progress, lookup, telemetry });
  const choiceHandler = createDialogueChoiceHandler({ games, lookup, ports: { runs: games, flags, progress, world }, telemetry });

  const { gameId } = await games.startGame('bench_player');
  const headers = { 'x-revision-id': revId };

  for (let i = 0; i < warmup + iterations; i++) {
    if (i === warmup) telemetry.clear();
    await sceneHandler({ playerId: 'bench_player', params: { gameId, slug: 'bench_scene' }, headers });
    await dlgHandler({ playerId: 'bench_player', params: { gameId, slug: 'bench_dlg' }, headers });
    await choiceHandler({
      playerId: 'bench_player',
      params: { gameId, slug: 'bench_dlg' },
      headers,
      body: { choiceId: 'c1' },
    });
  }

  return {
    iterations,
    sceneResolve: telemetry.latenciesFor('scene_resolved'),
    dialogueResolve: telemetry.latenciesFor('dialogue_resolved'),
    dialogueChoice: telemetry.latenciesFor('dialogue_choice_applied'),
    telemetryCount: telemetry.events.length,
  };
}
