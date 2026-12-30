import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { EventEmitter } from 'eventemitter3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({ default: { Scene: class {} } }));
vi.mock('../../src/scenes/location/npc-renderer', () => ({ renderNPCs: vi.fn() }));
vi.mock('../../src/utils/api', () => ({
  movePlayer: vi.fn(),
  getPlayerState: vi.fn(),
  getLocation: vi.fn(),
  getAllLocations: vi.fn(() => new Promise(() => undefined)),
}));

import MapView from '../../src/components/MapView';
import { LocationScene } from '../../src/scenes/LocationScene';
import { bootstrapScene, createSleepButton } from '../../src/scenes/location/location-scene-assets';
import * as api from '../../src/utils/api';
import { eventBus } from '../../src/utils/EventBus';

const payload = (id: string, isSleepLocation = false) => ({
  scene: { id, title: id, backgroundUrl: '', ambientSoundUrl: null, mood: 'neutral', isSleepLocation },
  npcs: [],
});

// The real scene class, with only the Phaser objects it touches replaced.
function makeScene(): any {
  const scene: any = new LocationScene();
  scene.cameras = { main: { width: 800, height: 600, fadeIn: vi.fn(), fadeOut: vi.fn() } };
  scene.input = { enabled: true };
  scene.loadingOverlay = { show: vi.fn(), hide: vi.fn() };
  scene.locationValueText = { setText: vi.fn() };
  scene.moodValueText = { setText: vi.fn() };
  scene.sleepButton = { setVisible: vi.fn() };
  return scene;
}

const moveTo = (id: string, isSleepLocation = false) => ({
  success: true,
  data: { ...payload(id, isSleepLocation), to_location_id: id, from_location_id: 'old', time_blocks_remaining: 40, tb_cost: 2 },
});

describe('map, travel and sleep', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders the map', () => {
    expect(renderToString(createElement(MapView, {}))).toContain('<');
  });

  it('shows the new place after a paid move, and the sleep button only where sleep is allowed', async () => {
    const scene = makeScene();
    const failed = vi.fn();
    const complete = vi.fn();
    eventBus.on('travel:failed', failed);
    eventBus.on('travel:complete', complete);

    vi.mocked(api.movePlayer).mockResolvedValueOnce(moveTo('apartment', true));
    await scene.travelTo('apartment');
    expect(scene.locationValueText.setText).toHaveBeenLastCalledWith('apartment');
    expect(scene.sleepButton.setVisible).toHaveBeenLastCalledWith(true);

    vi.mocked(api.movePlayer).mockResolvedValueOnce(moveTo('cafe'));
    await scene.travelTo('cafe');
    expect(scene.locationValueText.setText).toHaveBeenLastCalledWith('cafe');
    expect(scene.sleepButton.setVisible).toHaveBeenLastCalledWith(false);

    expect(failed).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('does not let the slower first load replace the place just travelled to', async () => {
    const scene = makeScene();
    let answer!: (value: unknown) => void;
    vi.mocked(api.getPlayerState).mockResolvedValue({ success: true, data: { locationId: 'old' } });
    vi.mocked(api.getLocation).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    vi.mocked(api.movePlayer).mockResolvedValueOnce(moveTo('new'));

    const firstLoad = scene.loadCurrentLocation();
    await scene.travelTo('new');
    answer({ success: true, data: payload('old') });
    await firstLoad;

    expect(scene.locationValueText.setText.mock.calls).toEqual([['new']]);
  });

  it('finishes loading a place when several of its pictures are missing', async () => {
    const keys: string[] = [];
    const load: any = new EventEmitter();
    load.image = (key: string) => keys.push(key);
    load.start = () => undefined;
    const overlay = { show: vi.fn(), hide: vi.fn() };

    const loading = bootstrapScene(
      { load, textures: { exists: () => false } } as any,
      { scene: { id: 's', title: 's', backgroundUrl: '/bg.png' }, npcs: [{ characterId: 'a', portraitUrl: '/a.png' }] },
      new Map(),
      overlay as any,
    );
    keys.forEach((key) => load.emit('loaderror', { key }));
    await loading;

    expect(keys).toEqual(['bg-s', 'npc-a']);
    expect(overlay.hide).toHaveBeenCalled();
  });

  it('starts sleep when the button is pressed', () => {
    const handlers: Record<string, () => void> = {};
    const object: any = new Proxy({}, {
      get: (_t, name) => (...args: any[]) => {
        if (name === 'on') handlers[args[0]] = args[1];
        return object;
      },
    });
    const initiate = vi.fn();
    eventBus.on('sleep:initiate', initiate);

    createSleepButton({
      cameras: { main: { width: 800 } },
      add: { container: () => object, graphics: () => object, text: () => object, rectangle: () => object },
    } as any);
    handlers.pointerdown();

    expect(initiate).toHaveBeenCalledTimes(1);
  });
});
