import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EventEmitter } from 'eventemitter3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({ default: { Scene: class {} } }));
vi.mock('../../src/scenes/location/npc-renderer', () => ({ renderNPCs: vi.fn() }));
vi.mock('../../src/utils/api', () => ({
  movePlayer: vi.fn(),
  getPlayerState: vi.fn(),
  getLocation: vi.fn(),
  getAllLocations: vi.fn(),
  getDistrictMap: vi.fn(),
}));

import MapView from '../../src/components/MapView';
import { LocationScene } from '../../src/scenes/LocationScene';
import { bootstrapScene, createPhoneButton, createSleepButton } from '../../src/scenes/location/location-scene-assets';
import * as api from '../../src/utils/api';
import { eventBus } from '../../src/utils/EventBus';
import { listenInScene } from '../../src/utils/sceneListener';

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

  it('lists the places of a district that has no tiles yet, and a click goes there', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    vi.mocked(api.getDistrictMap).mockResolvedValue({ success: true, data: { name: 'Port', tiles: [] } });
    vi.mocked(api.getAllLocations).mockResolvedValue({
      success: true,
      data: { locations: [
        { id: 'yacht', name: 'Yacht', district_slug: 'port' },
        { id: 'cafe', name: 'Café', district_slug: 'south' },
      ] },
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => root.render(createElement(MapView, { initialDistrict: 'port' })));

    const cards = [...container.querySelectorAll<HTMLButtonElement>('.district-card')];
    expect(cards.map((card) => card.querySelector('h3')!.textContent)).toEqual(['Yacht']);
    act(() => cards[0].dispatchEvent(new MouseEvent('click', { bubbles: true })));
    // React listens on the root container, so it works while detached from the page.
    expect(window.location.pathname).toBe('/city/loc/yacht');
    act(() => root.unmount());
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

  it('announces only the last of two trips that overlap', async () => {
    const scene = makeScene();
    const complete = vi.fn();
    eventBus.on('travel:complete', complete);
    vi.mocked(api.movePlayer).mockResolvedValueOnce(moveTo('first')).mockResolvedValueOnce(moveTo('second'));

    await Promise.all([scene.travelTo('first'), scene.travelTo('second')]);

    expect(scene.locationValueText.setText.mock.calls).toEqual([['second']]);
    expect(complete.mock.calls.map(([trip]) => trip.locationId)).toEqual(['second']);
  });

  it('gives descriptions as plain text, with tags still harmless', async () => {
    const real = await vi.importActual<typeof api>('../../src/utils/api');
    const body = { success: true, data: { locations: [{ description: 'N&amp;M&#x27;s &lt;b&gt;' }, { description: null }] } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })));

    const result = await real.getAllLocations();

    expect(result.data.locations.map((l: any) => l.description)).toEqual(["N&M's <b>", '']);
    vi.unstubAllGlobals();
  });

  it.each(['shutdown', 'destroy'])('a scene stops listening on %s, so leaving and coming back does not crash', (end) => {
    const scene: any = { events: new EventEmitter() };
    const heard = vi.fn();
    listenInScene(scene, 'test:scene-event', heard);
    eventBus.emit('test:scene-event');
    scene.events.emit(end);
    eventBus.emit('test:scene-event');
    expect(heard).toHaveBeenCalledTimes(1);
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
    load.emit('loaderror', { key: keys[0] }); // npc-a reports nothing, as when the server answers with a page
    load.emit('complete');
    await loading;

    expect(keys).toEqual(['bg-s', 'npc-a']);
    expect(overlay.hide).toHaveBeenCalled();
  });

  it('shows the place, time and credits of a new run without travelling there', async () => {
    const scene = makeScene();
    scene.events = new EventEmitter();
    scene.registerEventHandlers();
    scene.currentPayload = payload('old');
    window.history.replaceState(null, '', '/city/loc/old');
    const loaded = vi.fn();
    eventBus.on('player:state-loaded', loaded);
    vi.mocked(api.getPlayerState).mockResolvedValue({ success: true, data: { locationId: 'start', timeBlocks: 48, credits: 100 } });
    vi.mocked(api.getLocation).mockResolvedValue({ success: true, data: payload('start') });

    eventBus.emit('run:started');

    await vi.waitFor(() => expect(window.location.pathname).toBe('/city/loc/start'));
    expect(loaded).toHaveBeenCalledWith({ timeBlocks: 48, credits: 100 });
    expect(scene.locationValueText.setText).toHaveBeenLastCalledWith('start');
    expect(api.movePlayer).not.toHaveBeenCalled();
    scene.events.emit('shutdown');
  });

  it('shows the real time and credits when the player enters', async () => {
    const loaded = vi.fn();
    eventBus.on('player:state-loaded', loaded);
    vi.mocked(api.getPlayerState).mockResolvedValue({ success: true, data: { locationId: 'home', timeBlocks: 40, credits: 90 } });
    vi.mocked(api.getLocation).mockResolvedValue({ success: true, data: payload('home') });

    await makeScene().loadCurrentLocation();

    expect(loaded.mock.calls).toEqual([[{ timeBlocks: 40, credits: 90 }]]);

    // When a trip answers first, its time is the newer one, but the credits are still needed.
    const travelled = makeScene();
    travelled.currentPayload = payload('cafe');
    await travelled.loadCurrentLocation();
    expect(loaded).toHaveBeenLastCalledWith({ credits: 90 });
  });

  it.each([
    ['sleep:initiate', createSleepButton],
    ['phone:open', createPhoneButton],
  ])('sends %s when its button is pressed', (event, createButton) => {
    const handlers: Record<string, () => void> = {};
    const object: any = new Proxy({}, {
      get: (_t, name) => (...args: any[]) => {
        if (name === 'on') handlers[args[0]] = args[1];
        return object;
      },
    });
    const pressed = vi.fn();
    eventBus.on(event, pressed);

    createButton({
      cameras: { main: { width: 800 } },
      add: { container: () => object, graphics: () => object, text: () => object, rectangle: () => object, circle: () => object },
    } as any);
    handlers.pointerdown();

    expect(pressed).toHaveBeenCalledTimes(1);
  });
});
