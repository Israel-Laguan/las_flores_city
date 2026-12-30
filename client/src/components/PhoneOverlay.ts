import { eventBus } from '../utils/EventBus';
import { phoneStore } from '../store/PhoneStore';
import { PhoneBridge } from '../bridge/PhoneBridge';
import { MessagesApp } from '../ui/apps/MessagesApp';
import { VaultApp } from '../ui/apps/VaultApp';
import { SettingsApp } from '../ui/apps/SettingsApp';
import { IdentityApp } from '../ui/apps/IdentityApp';
import { MyMeApp } from '../ui/apps/MyMeApp';
import { BancoApp } from '../ui/apps/BancoApp';
import { BancoFlashController } from '../ui/apps/BancoFlashController';
export class PhoneOverlay {
  private viewport: HTMLElement;
  private navBar: HTMLElement;
  private navButtons: Map<string, HTMLButtonElement> = new Map();
  private apps: Map<string, HTMLElement> = new Map();
  private bridge: PhoneBridge;
  private appInstances: Array<object> = [];
  private flashController: BancoFlashController | null = null;
  private lockedApps: Set<string> = new Set();
  private subs: Array<[string, (...a: any[]) => void]> = [];
  private unsubStore: (() => void) | null = null;

  constructor() {
    this.viewport = document.getElementById('phone-app-content') ?? document.body.appendChild(
      Object.assign(document.createElement('main'), {
        id: 'phone-app-content',
        className: 'app-viewport',
      })
    );
    this.navBar = document.getElementById('phone-nav-bar') ?? document.body.appendChild(
      Object.assign(document.createElement('footer'), {
        id: 'phone-nav-bar',
        className: 'nav-bar',
      })
    );

    // PhoneBridge owns open/close transitions and status-bar rendering
    this.bridge = new PhoneBridge('phone-overlay');

    this.createApps();
    this.createNavBar();
    this.setupEventListeners();

// Mount default app
    this.switchApp('feed');
  }

  // ── App content builders ───────────────────────────────────────────────────

  private createApps(): void {
    const feed = document.createElement('div');
    feed.innerHTML = `
      <h3 id="phone-tb-display" style="margin:0 0 15px;color:var(--neon-cyan);border-bottom:1px solid var(--neon-cyan);padding-bottom:5px;">FEED — TB: 48/48</h3>
      <p style="color:#888;">Your personalized news feed is empty.</p>
    `;
    this.apps.set('feed', feed);

    const messages = document.createElement('div');
    const messagesApp = new MessagesApp(messages);
    this.appInstances.push(messagesApp);
    this.apps.set('messages', messages);

    const home = document.createElement('div');
    home.innerHTML = `
      <h3 style="margin:0 0 15px;color:var(--neon-cyan);border-bottom:1px solid var(--neon-cyan);padding-bottom:5px;">HOME</h3>
      <p style="color:#888;">Phone OS home.</p>
    `;
    this.apps.set('home', home);

    const banco = document.createElement('div');
    const bancoApp = new BancoApp(banco);
    this.appInstances.push(bancoApp);
    this.apps.set('banco', banco);
    this.flashController = new BancoFlashController();

    const trabajando = document.createElement('div');
    trabajando.innerHTML = `
      <h3 id="phone-tb-display" data-testid="tb-display" style="margin:0 0 15px;color:var(--neon-cyan);border-bottom:1px solid var(--neon-cyan);padding-bottom:5px;">TRABAJANDO — TB: 48/48</h3>
      <p style="color:#888;">Local gig contracts available.</p>
      <button data-testid="gig-execute" style="margin-top:10px;padding:8px 12px;background:var(--neon-cyan);color:#001;border:0;">Execute</button>
    `;
    trabajando.querySelector<HTMLButtonElement>('[data-testid="gig-execute"]')?.addEventListener('click', () => {
      const state = phoneStore.getState();
      phoneStore.updateState({
        timeBlocks: Math.max(0, state.timeBlocks - 1),
        credits: state.credits + 25,
      });
      this.updateTBDisplay(state.timeBlocks - 1);
      this.updatePlayerInfo({ credits: state.credits + 25 });
    });
    this.apps.set('trabajando', trabajando);

    const vault = document.createElement('div');
    const vaultApp = new VaultApp(vault);
    this.appInstances.push(vaultApp);
    this.apps.set('vault', vault);

    const identity = document.createElement('div');
    const identityApp = new IdentityApp(identity);
    this.appInstances.push(identityApp);
    this.apps.set('identity', identity);

    const settings = document.createElement('div');
    const settingsApp = new SettingsApp(settings);
    this.appInstances.push(settingsApp);
    this.apps.set('settings', settings);

    const myme = document.createElement('div');
    const mymeApp = new MyMeApp(myme);
    this.appInstances.push(mymeApp);
    this.apps.set('myme', myme);
  }

  private createNavBar(): void {
    const tabs: Array<{ label: string; key: string }> = [
      { label: 'Home', key: 'home' },
      { label: 'Feed', key: 'feed' },
      { label: 'Messages', key: 'messages' },
      { label: 'Banco', key: 'banco' },
      { label: 'Trabajando', key: 'trabajando' },
      { label: 'MyMe', key: 'myme' },
      { label: 'Vault', key: 'vault' },
      { label: 'Identity', key: 'identity' },
      { label: 'Settings', key: 'settings' },
    ];

    this.navBar.replaceChildren(); // the bar outlives this overlay, which is rebuilt on every visit
    tabs.forEach(({ label, key }) => {
      const btn = document.createElement('button');
      btn.textContent = label;
      btn.dataset.navKey = key;
      btn.style.cssText = `
        flex:1;padding:8px;border:none;background:transparent;
        color:var(--neon-cyan);cursor:pointer;font-family:monospace;
        font-size:11px;text-transform:uppercase;position:relative;
      `;
      btn.addEventListener('click', () => {
        // 7.5.2: block navigation to locked apps
        if (this.lockedApps.has(key)) return;
        this.switchApp(key);
      });
      btn.addEventListener('mouseenter', () => { btn.style.background = 'rgba(0,255,255,0.08)'; });
      btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
      this.navButtons.set(key, btn);
      this.navBar.appendChild(btn);
    });

    this.unsubStore = phoneStore.subscribe((state) => this.updateNavBadges(state));
    this.updateNavBadges(phoneStore.getState());
  }

  private updateNavBadges(state: ReturnType<typeof phoneStore.getState>): void {
    const vaultBtn = this.navButtons.get('vault');
    if (!vaultBtn) return;

    const existingDot = vaultBtn.querySelector('.nav-unread-dot');
    existingDot?.remove();

    if (state.hasNewVaultItem) {
      const dot = document.createElement('span');
      dot.className = 'nav-unread-dot';
      dot.setAttribute('aria-label', 'new evidence');
      vaultBtn.appendChild(dot);
    }
  }

  private switchApp(key: string): void {
    const app = this.apps.get(key);
    if (!app) return;
    this.viewport.innerHTML = '';
    this.viewport.appendChild(app);
    eventBus.emit('phone:app-opened', key);
    eventBus.emit('phone:navigate', key);
    phoneStore.updateState({ currentRoute: key as any });
  }

  // ── Event listeners ───────────────────────────────────────────────────

  private onKeyDown = (e: KeyboardEvent): void => {
    // Keyboard: block VN engine shortcuts while phone is open (§5.1)
    if (phoneStore.getState().isOpen) return;
    if (e.code === 'KeyP') eventBus.emit('phone:open');
  };

  private listen(event: string, callback: (...args: any[]) => void): void {
    this.subs.push([event, callback]);
    eventBus.on(event, callback);
  }

  private setupEventListeners(): void {
    document.addEventListener('keydown', this.onKeyDown);

    this.listen('tb:updated', (remaining: number) => {
      this.updateTBDisplay(remaining);
    });

    this.listen('player:state-loaded', (data: any) => {
      this.updatePlayerInfo(data);
    });

    this.listen('vault:new_item_unlocked', () => {
      phoneStore.updateState({ hasNewVaultItem: true });
    });

    // 7.5.2 — Onboarding Lock: lock/unlock specific nav apps
    this.listen('ui:lock-phone-apps', (locked: boolean) => {
      this.setAppsDisabled(['myme', 'trabajando'], locked);
    });
  }

  // 7.5.2 — Disable/enable a set of nav app buttons and track lock state
  private setAppsDisabled(appKeys: string[], disabled: boolean): void {
    for (const key of appKeys) {
      const btn = this.navButtons.get(key);
      if (!btn) continue;
      if (disabled) {
        this.lockedApps.add(key);
        btn.style.opacity = '0.35';
        btn.style.cursor = 'not-allowed';
        btn.title = 'Unavailable during onboarding';
      } else {
        this.lockedApps.delete(key);
        btn.style.opacity = '1';
        btn.style.cursor = 'pointer';
        btn.title = '';
      }
    }
  }

  private updateTBDisplay(remaining: number): void {
    const tbHeader = document.getElementById('phone-tb-display');
    if (tbHeader) tbHeader.textContent = `FEED — TB: ${remaining}/48`;

    const identityTb = document.getElementById('identity-tb');
    if (identityTb) identityTb.textContent = `${remaining}/48`;
  }

  private updatePlayerInfo(data: any): void {
    const nameEl = document.getElementById('identity-name');
    if (nameEl && data.username) nameEl.textContent = data.username;

    const creditsEl = document.getElementById('identity-credits');
    if (creditsEl && data.credits !== undefined) creditsEl.textContent = data.credits.toString();

    const goldEl = document.getElementById('identity-gold');
    if (goldEl && data.goldCredits !== undefined) goldEl.textContent = data.goldCredits.toString();

    if (data.timeBlocks !== undefined) this.updateTBDisplay(data.timeBlocks);

    if (data.isNsfwUnlocked !== undefined) {
      phoneStore.updateState({ isNsfwUnlocked: data.isNsfwUnlocked });
    }
  }

  destroy(): void {
    this.bridge.destroy();
    document.removeEventListener('keydown', this.onKeyDown);
    for (const [event, callback] of this.subs) eventBus.off(event, callback);
    this.subs = [];
    this.unsubStore?.();
    this.unsubStore = null;
    for (const instance of this.appInstances) {
      if ('destroy' in instance && typeof (instance as any).destroy === 'function') {
        (instance as any).destroy();
      }
    }
    this.appInstances = [];
    this.flashController?.destroy();
    this.flashController = null;
  }
}

