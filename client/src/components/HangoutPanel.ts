import '../styles/hangout.css';
import { hangoutIdb, type HangoutIdbStore } from '../hangout/hangoutIdb';
import { runHangoutTurn, type HangoutRunnerDeps } from '../hangout/hangoutRunner';
import { getSanitizedPostureCue, isHangoutEligible } from '../hangout/postureCues';
import type { HangoutContext, HangoutTranscriptEntry } from '../hangout/types';
import { eventBus } from '../utils/EventBus';

export interface HangoutOpenPayload {
  gameId?: string;
  context: HangoutContext;
  urgentThreadActive?: boolean;
}

/**
 * Optional "4th choice / free-form AI Hangout" panel.
 * Strictly operates between authored beats: automatically blocked/closed when
 * an authored dialogue or urgent StoryThread opens.
 */
export class HangoutPanel {
  private container: HTMLDivElement;
  private dialogueActive = false;
  private urgentThreadActive = false;
  private current: HangoutOpenPayload | null = null;
  private busy = false;
  private readonly idb: HangoutIdbStore;
  private readonly runnerDeps: HangoutRunnerDeps;
  private readonly onDialogueOpened = () => {
    this.dialogueActive = true;
    this.close();
  };
  private readonly onDialogueClosed = () => {
    this.dialogueActive = false;
  };
  private readonly onUrgentThread = () => {
    this.urgentThreadActive = true;
    this.close();
  };
  private readonly onUrgentThreadCleared = () => {
    this.urgentThreadActive = false;
  };
  private readonly onHangoutOpen = (payload: HangoutOpenPayload) => {
    void this.open(payload).catch((err) => {
      console.error('[HangoutPanel] Failed to open:', err);
    });
  };
  private readonly onHangoutClose = () => this.close();

  constructor(opts: { idb?: HangoutIdbStore; runnerDeps?: HangoutRunnerDeps; container?: HTMLDivElement } = {}) {
    this.idb = opts.idb ?? hangoutIdb;
    this.runnerDeps = opts.runnerDeps ?? {};
    this.container = opts.container ?? this.ensureContainer();
    this.bindEvents();
  }

  private ensureContainer(): HTMLDivElement {
    const existing = document.getElementById('hangout-panel') as HTMLDivElement | null;
    if (existing) return existing;
    const el = document.createElement('div');
    el.id = 'hangout-panel';
    document.body.appendChild(el);
    return el;
  }

  private bindEvents(): void {
    eventBus.on('dialogue:opened', this.onDialogueOpened);
    eventBus.on('dialogue:closed', this.onDialogueClosed);
    eventBus.on('story-thread:urgent', this.onUrgentThread);
    eventBus.on('story-thread:cleared', this.onUrgentThreadCleared);
    eventBus.on('hangout:open', this.onHangoutOpen);
    eventBus.on('hangout:close', this.onHangoutClose);
  }

  destroy(): void {
    this.close();
    eventBus.off('dialogue:opened', this.onDialogueOpened);
    eventBus.off('dialogue:closed', this.onDialogueClosed);
    eventBus.off('story-thread:urgent', this.onUrgentThread);
    eventBus.off('story-thread:cleared', this.onUrgentThreadCleared);
    eventBus.off('hangout:open', this.onHangoutOpen);
    eventBus.off('hangout:close', this.onHangoutClose);
    this.container.innerHTML = '';
  }

  private checkEligible(overrideUrgent?: boolean): boolean {
    return isHangoutEligible({
      dialogueActive: this.dialogueActive,
      urgentThreadActive: Boolean(this.urgentThreadActive || overrideUrgent),
    });
  }

  /** Resets rendered state on logout while keeping eventBus startup subscriptions active. */
  reset(): void {
    this.close();
    this.busy = false;
    this.container.innerHTML = '';
  }

  async open(payload: HangoutOpenPayload): Promise<boolean> {
    if (!this.checkEligible(payload.urgentThreadActive)) {
      return false;
    }
    this.current = payload;
    this.renderShell(payload.context);
    this.container.classList.add('open');
    try {
      await this.refreshTranscript(payload.context.characterId);
    } catch (err) {
      this.setStatus(
        err instanceof Error ? `Local storage error: ${err.message}` : 'Local storage unavailable.',
        true,
      );
    }
    return true;
  }

  close(): void {
    this.container.classList.remove('open');
    this.current = null;
  }

  private renderShell(ctx: HangoutContext): void {
    const cue = getSanitizedPostureCue(ctx.posture);
    this.container.innerHTML = `
      <div class="hangout-box" role="region" aria-label="AI Hangout">
        <div class="hangout-header">
          <div>
            <span class="hangout-title"></span>
            <span class="hangout-posture-badge"></span>
          </div>
          <div class="hangout-header-actions">
            <span class="hangout-privacy-badge">LOCAL INDEXEDDB ONLY</span>
            <button type="button" class="hangout-close-btn" data-action="close" aria-label="Close hangout">×</button>
          </div>
        </div>
        <div class="hangout-transcript" aria-live="polite"></div>
        <div class="hangout-status" role="status"></div>
        <form class="hangout-form">
          <input type="text" class="hangout-input" aria-label="Hangout message" placeholder="Say something in character…" maxlength="400" autocomplete="off" />
          <button type="submit" class="hangout-send-btn">SEND</button>
        </form>
      </div>
    `;

    const titleEl = this.container.querySelector('.hangout-title');
    if (titleEl) titleEl.textContent = `HANGOUT // ${ctx.characterName}`;
    const badgeEl = this.container.querySelector('.hangout-posture-badge');
    if (badgeEl) badgeEl.textContent = cue.label;

    this.container.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.container.querySelector('.hangout-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleSubmit();
    });
  }

  private async refreshTranscript(characterId: string): Promise<void> {
    const logEl = this.container.querySelector('.hangout-transcript');
    if (!logEl) return;
    const entries = await this.idb.listTranscript(characterId, 12);
    this.renderTranscriptEntries(logEl, entries);
  }

  private renderTranscriptEntries(logEl: Element, entries: HangoutTranscriptEntry[]): void {
    logEl.innerHTML = '';
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'hangout-empty';
      empty.textContent =
        'No local hangout history yet. Messages are sent to the LLM endpoint you configure; keys and transcripts are stored locally in browser IndexedDB.';
      logEl.appendChild(empty);
      return;
    }
    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = `hangout-msg hangout-msg-${entry.role}`;
      const who = document.createElement('span');
      who.className = 'hangout-msg-role';
      who.textContent = entry.role === 'player' ? 'YOU: ' : 'NPC: ';
      const body = document.createElement('span');
      body.textContent = entry.text;
      row.append(who, body);
      logEl.appendChild(row);
    }
    logEl.scrollTop = logEl.scrollHeight;
  }

  private setStatus(text: string, isError = false): void {
    const el = this.container.querySelector<HTMLElement>('.hangout-status');
    if (!el) return;
    el.textContent = text;
    el.dataset.error = isError ? 'true' : 'false';
  }

  private async handleSubmit(): Promise<void> {
    if (!this.current) return;
    if (this.busy) {
      this.setStatus('Wait for the current turn to finish…');
      return;
    }
    const input = this.container.querySelector<HTMLInputElement>('.hangout-input');
    const sendBtn = this.container.querySelector<HTMLButtonElement>('.hangout-send-btn');
    const message = input?.value.trim() ?? '';
    if (!message) return;

    const activePayload = this.current;
    const activeCharId = activePayload.context.characterId;
    this.busy = true;
    if (sendBtn) sendBtn.disabled = true;
    this.setStatus('Thinking locally…');

    try {
      const result = await runHangoutTurn(
        {
          gameId: activePayload.gameId,
          context: activePayload.context,
          playerMessage: message,
        },
        {
          idb: this.idb,
          isEligible: () => this.checkEligible(activePayload.urgentThreadActive),
          ...this.runnerDeps,
        },
      );
      if (this.current !== activePayload) return;
      if (input && input.value.trim() === message) input.value = '';
      await this.refreshTranscript(activeCharId);

      const parts: string[] = [];
      if (result.intent?.daily_vibe) parts.push(`Vibe: ${result.intent.daily_vibe}`);
      if (result.intent?.familiarity_delta !== undefined) {
        const d = result.intent.familiarity_delta;
        parts.push(`Familiarity ${d >= 0 ? `+${d}` : d}`);
      }
      if (result.syncError) parts.push(`(Sync: ${result.syncError})`);
      this.setStatus(parts.join(' · ') || 'Saved locally.');
    } catch (err) {
      if (this.current === activePayload) {
        this.setStatus(err instanceof Error ? err.message : 'Hangout failed', true);
      }
    } finally {
      this.busy = false;
      const latestSendBtn = this.container.querySelector<HTMLButtonElement>('.hangout-send-btn');
      if (latestSendBtn) latestSendBtn.disabled = false;
    }
  }
}
