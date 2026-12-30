import Phaser from 'phaser';
import { BootScene } from './scenes/BootScene';
import { WorldScene } from './scenes/WorldScene';
import { LocationScene } from './scenes/LocationScene';
import './styles/comms.css';
import './styles/vault.css';
import './styles/banco.css';
import { DialogueUI } from './components/DialogueUI';
import { DialogueVisualLayer } from './components/DialogueVisualLayer';
import { MonologueFeed } from './components/MonologueFeed';
import { BreakthroughAlert } from './components/effects/BreakthroughAlert';
import { TerminalModal } from './components/TerminalModal';
import { HangoutPanel } from './components/HangoutPanel';
import { hangoutIdb } from './hangout/hangoutIdb';
import { invalidateHangoutSession } from './hangout/hangoutRunner';
import { PhoneOverlay } from './components/PhoneOverlay';
import { SleepOverlay } from './components/SleepOverlay';
import { LoginMenu } from './components/LoginMenu';
import { ViewportManager } from './bridge/ViewportManager';
import { initThemeEngine } from './utils/themeEngine';
import { eventBus } from './utils/EventBus';
import { getCurrentPath, navigateTo, startRouter } from './router';
import { registerRoutes } from './router/routes.js';
import { createElement } from 'react';
import * as api from './utils/api';

declare global {
  interface Window {
    __lasFloresInitialized?: boolean;
    __lasFloresBootError?: Error;
    __lasFloresBootReady?: boolean;
  }
}

export function reportBootFailure(err: Error): void {
  window.__lasFloresBootError = err;
  window.dispatchEvent(new CustomEvent('lf:boot-error', { detail: err }));
  console.error('[boot] Fatal boot failure:', err);

  if (!document.getElementById('lf-boot-error')) {
    const banner = document.createElement('div');
        banner.id = 'lf-boot-error';
    banner.setAttribute('role', 'alert');
    banner.setAttribute('aria-live', 'assertive');
    banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;padding:16px;background:#c00;color:#fff;font:14px/1.4 monospace;text-align:center;';
    banner.textContent = `Boot Error: ${err.message || 'Unknown error'}`;
    document.body.appendChild(banner);
  }
}

export let gameInstance: Phaser.Game | null = null;
export let phoneOverlayInstance: PhoneOverlay | null = null;
export let sleepOverlayInstance: SleepOverlay | null = null;
export let hangoutPanelInstance: HangoutPanel | null = null;
export let currentView: { destroy: () => void } | null = null;
export let isAuthenticated = false;
export let cachedPlayerState: any = null;

export function destroyGame(): void {
  if (phoneOverlayInstance) {
    phoneOverlayInstance.destroy();
    phoneOverlayInstance = null;
  }
  if (gameInstance) {
    gameInstance.destroy(true);
    gameInstance = null;
  }
}

export function destroyCurrentView(): void {
  if (currentView) {
    currentView.destroy();
    currentView = null;
  }
}

async function mountReactView(component: any, props: Record<string, unknown>): Promise<void> {
  const container = document.getElementById('view-container') as HTMLDivElement;
  const mountEl = document.createElement('div');
  container.appendChild(mountEl);
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(mountEl);
  root.render(createElement(component, props));
  currentView = { destroy: () => { root.unmount(); mountEl.remove(); } };
}

export function hideAllContainers(): void {
  document.getElementById('login-menu')!.style.display = 'none';
  document.getElementById('view-container')!.style.display = 'none';
  document.getElementById('game-container')!.style.display = 'none';
}

function initOverlaysAndTheme(): boolean {
  try {
    // Kept for the whole session: it never stops listening, so a second one would sleep twice.
    sleepOverlayInstance ??= new SleepOverlay();
    phoneOverlayInstance = new PhoneOverlay();
    initThemeEngine();
    return true;
  } catch (err) {
    reportBootFailure(err instanceof Error ? err : new Error(String(err)));
    destroyGame();
    return false;
  }
}

export function startGame(): void {
  hideAllContainers();
  document.getElementById('game-container')!.style.display = 'flex';

  destroyGame();

  try {
    gameInstance = new Phaser.Game(config);
  } catch (err) {
    reportBootFailure(err instanceof Error ? err : new Error(String(err)));
    return;
  }

  if (!initOverlaysAndTheme()) return;
  window.__lasFloresBootReady = true;
}

const config: Phaser.Types.Core.GameConfig = {
  type: Phaser.AUTO,
  width: 800,
  height: 600,
  parent: 'game-container',
  backgroundColor: '#0a0a1a',
  physics: {
    default: 'arcade',
    arcade: {
      gravity: { x: 0, y: 0 },
      debug: false,
    },
  },
  scene: [BootScene, WorldScene, LocationScene],
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
  },
};

async function startGameForLocation(locationId: string): Promise<void> {
  hideAllContainers();
  document.getElementById('game-container')!.style.display = 'flex';

  destroyGame();

  try {
    gameInstance = new Phaser.Game(config);
  } catch (err) {
    reportBootFailure(err instanceof Error ? err : new Error(String(err)));
    return;
  }
  if (!initOverlaysAndTheme()) return;

  try {
    gameInstance.scene.start('LocationScene');
  } catch {
    gameInstance.scene.add('LocationScene', LocationScene, true);
  }

  let attempts = 0;
  const maxAttempts = 600;
  const game = gameInstance;
  const waitForReady = () => {
    if (gameInstance !== game) return; // the player left before this game was ready
    if (gameInstance?.scene.isActive('LocationScene')) {
      eventBus.emit('city:travel-to', { locationId });
      window.__lasFloresBootReady = true;
    } else if (++attempts < maxAttempts) {
      requestAnimationFrame(waitForReady);
    } else {
      console.warn('[main] LocationScene did not become active, falling back to /city');
      navigateTo('/city', true);
    }
  };
  waitForReady();
}

registerRoutes({
  destroyGame,
  destroyCurrentView,
  setCurrentView: (view) => { currentView = view; },
  hideAllContainers,
  startGame,
  startGameForLocation,
  getIsAuthenticated: () => isAuthenticated,
  getCachedPlayerState: () => cachedPlayerState,
  mountReactView,
  getGameInstance: () => gameInstance,
  reportBootFailure,
});

window.addEventListener('lf:dialogue-start', (e: Event) => {
  eventBus.emit('dialogue:start', (e as CustomEvent).detail);
});

window.addEventListener('lf:show_confirm', (e: Event) => {
  eventBus.emit('ui:show_confirm', (e as CustomEvent).detail);
});
window.addEventListener('lf:show_error', (e: Event) => {
  eventBus.emit('ui:show_error', (e as CustomEvent).detail);
});

async function initOnce() {
  if (window.__lasFloresInitialized) return;

  window.__lasFloresInitialized = true;
  installBootWatchdog();

  const viewportManager = new ViewportManager();
  (window as any).__viewportManager = viewportManager;
  new DialogueUI();
  new DialogueVisualLayer();
  new MonologueFeed();
  new BreakthroughAlert();
  new TerminalModal();
  hangoutPanelInstance = new HangoutPanel();

  startRouter();

  eventBus.on('tb:updated', (remaining: number) => {
    const tbEl = document.getElementById('tb-display');
    if (tbEl) {
      tbEl.textContent = `${remaining}/48`;
      tbEl.style.color = remaining <= 5 ? '#ff0000' : remaining <= 10 ? '#ffff00' : '';
    }
  });

  eventBus.on('player:state-loaded', (data: any) => {
    const tbEl = document.getElementById('tb-display');
    if (tbEl && data.timeBlocks !== undefined) tbEl.textContent = `${data.timeBlocks}/48`;
    const creditsEl = document.getElementById('credits-display');
    if (creditsEl && data.credits !== undefined) creditsEl.textContent = data.credits.toString();
    const locationEl = document.getElementById('location-display');
    if (locationEl && data.locationId) locationEl.textContent = data.locationName || 'Unknown';
  });

  eventBus.on('sleep:complete', (data: any) => {
    eventBus.emit('player:state-loaded', { timeBlocks: data.time_blocks, credits: data.credits });
  });

  eventBus.on('location:rendered', (payload: any) => {
    const locationEl = document.getElementById('location-display');
    if (locationEl) locationEl.textContent = payload.scene.title;
  });

  eventBus.on('travel:complete', (data: any) => {
    // Opening the location route travels there, so only do it if the URL is not already on it.
    const path = `/city/loc/${data.locationId}`;
    if (data.locationId && getCurrentPath() !== path) navigateTo(path, true);
  });

  eventBus.on('city:travel-to', async (data: { locationId: string }) => {
    const scene = gameInstance?.scene.getScene('LocationScene');
    if (scene && typeof (scene as any).travelTo === 'function') {
      (scene as any).travelTo(data.locationId);
    }
  });

  eventBus.on('auth:login', () => { isAuthenticated = true; });
  eventBus.on('auth:logout', () => {
    isAuthenticated = false;
    cachedPlayerState = null;
    invalidateHangoutSession();
    hangoutPanelInstance?.reset();
    void hangoutIdb.clearAll().catch(() => undefined);
    destroyGame();
    destroyCurrentView();
    navigateTo('/', true);
  });
  eventBus.on('game:start', () => {
    if (!isAuthenticated) { navigateTo('/', true); return; }
    destroyCurrentView();
    navigateTo('/map');
  });

  const initialPath = window.location.pathname;
  initializeUI();
  restoreSession(initialPath);
}

function installBootWatchdog(): void {
  setTimeout(() => {
    if (window.__lasFloresBootError) return; // already reported
    if (window.__lasFloresBootReady) return; // complete startup succeeded

    reportBootFailure(new Error('Boot watchdog: startup did not complete within 15s'));
  }, 15000);
}

function initializeUI(): void {
  new LoginMenu();
  hideAllContainers();
  document.getElementById('login-menu')!.style.display = 'flex';
  navigateTo('/', true);
}

function restoreSession(initialPath: string): void {
  void (async () => {
    try {
      const state = await api.getPlayerState();
      if (state.success) {
        cachedPlayerState = state.data;
        isAuthenticated = true;
        navigateTo(initialPath !== '/' ? initialPath : '/main', true);
      }
    } catch (error: any) {
      if (error?.status !== 401) console.error('Session restore failed:', error);
    }
  })();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initOnce);
} else {
  initOnce();
}
