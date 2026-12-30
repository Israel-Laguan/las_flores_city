import { eventBus } from '../utils/EventBus';
import { phoneStore } from '../store/PhoneStore';
import { calculateInGameTime } from '../utils/time';

export class PhoneBridge {
  private containerElement: HTMLElement;
  private statusBarElement: HTMLElement;
  private unsubscribeStore: () => void;
  private subs: Array<[string, (...a: any[]) => void]> = [];

  constructor(containerId: string) {
    this.containerElement = document.getElementById(containerId) as HTMLElement;
    this.statusBarElement = document.getElementById('phone-status-bar') as HTMLElement;

    this.unsubscribeStore = phoneStore.subscribe((state) => this.render(state));
    (window as any).__phoneStore = {
      getState: () => phoneStore.getState(),
      setState: (patch: Partial<ReturnType<typeof phoneStore.getState>>) => phoneStore.updateState(patch),
    };
    this.initEventBindings();
    this.buildStatusBar();

    // Render initial state
    this.render(phoneStore.getState());
  }

  // Built once: render() only changes the texts, so the close button keeps its focus.
  private buildStatusBar(): void {
    if (!this.statusBarElement) return;
    this.statusBarElement.innerHTML = `
      <span id="phone-clock" data-testid="phone-clock" class="status-time"></span>
      <div class="status-icons">
        <span class="credits-pill credits-value" data-testid="credits-display"></span>
        <span class="battery-icon">⚡ 100%</span>
        <button type="button" class="phone-close" aria-label="Close phone">✕</button>
      </div>
    `;
    this.statusBarElement.querySelector('.phone-close')!.addEventListener('click', () => eventBus.emit('phone:close'));
  }

  private listen(event: string, callback: (...args: any[]) => void): void {
    this.subs.push([event, callback]);
    eventBus.on(event, callback);
  }

  private initEventBindings(): void {
    this.listen('phone:toggle', (forceState?: boolean) => {
      const current = phoneStore.getState().isOpen;
      phoneStore.updateState({ isOpen: forceState !== undefined ? forceState : !current });
    });

    this.listen('phone:open', () => phoneStore.updateState({ isOpen: true }));
    this.listen('phone:close', () => phoneStore.updateState({ isOpen: false }));

    this.listen('tb:updated', (remaining: number) => {
      phoneStore.updateState({ timeBlocks: remaining });
    });

    this.listen('player:state-loaded', (data: { credits?: number; goldCredits?: number; timeBlocks?: number }) => {
      phoneStore.updateState({
        ...(data.credits !== undefined && { credits: data.credits }),
        ...(data.goldCredits !== undefined && { goldCredits: data.goldCredits }),
        ...(data.timeBlocks !== undefined && { timeBlocks: data.timeBlocks }),
      });
    });

    this.listen('api:notification_received', (data: { unreadCount: number }) => {
      phoneStore.updateState({ unreadMessagesCount: data.unreadCount });
    });

    this.listen('vault:new_item_unlocked', () => {
      phoneStore.updateState({ hasNewVaultItem: true });
    });
  }

  private render(state: ReturnType<typeof phoneStore.getState>): void {
    const isCurrentlyOpen = this.containerElement.classList.contains('open');

    if (state.isOpen && !isCurrentlyOpen) {
      // Play slide-out mechanical sound before GPU transition kicks in
      eventBus.emit('audio:play_sfx', {
        key: 'sfx_phone_slide_out',
        url: 'https://cdn.lasflores2077.com/audio/sfx_phone_slide_out.mp3',
      });
      this.containerElement.classList.add('open');
      this.containerElement.style.pointerEvents = 'auto';
      eventBus.emit('phaser:disable_inputs');
    } else if (!state.isOpen && isCurrentlyOpen) {
      // Play slide-in mechanical sound before GPU transition kicks in
      eventBus.emit('audio:play_sfx', {
        key: 'sfx_phone_slide_in',
        url: 'https://cdn.lasflores2077.com/audio/sfx_phone_slide_in.mp3',
      });
      this.containerElement.classList.remove('open');
      this.containerElement.style.pointerEvents = 'none';
      eventBus.emit('phaser:enable_inputs');
    }

    if (this.statusBarElement) {
      this.statusBarElement.querySelector('.status-time')!.textContent = calculateInGameTime(state.timeBlocks);
      this.statusBarElement.querySelector('.credits-pill')!.textContent = `${state.credits} C$`;
    }
  }

  public destroy(): void {
    this.unsubscribeStore();
    for (const [event, callback] of this.subs) eventBus.off(event, callback);
    this.subs = [];
  }
}
