import type Phaser from 'phaser';
import { eventBus } from './EventBus';

/** Runs `callback` once the scene stops, or its whole game is destroyed (Phaser sends only `destroy` then). */
export function onSceneEnd(scene: Phaser.Scene, callback: () => void): void {
  scene.events.once('shutdown', callback);
  scene.events.once('destroy', callback);
}

/** Listens on the event bus for as long as the scene lives. */
export function listenInScene(scene: Phaser.Scene, event: string, callback: (...args: any[]) => void): void {
  eventBus.on(event, callback);
  onSceneEnd(scene, () => eventBus.off(event, callback));
}
