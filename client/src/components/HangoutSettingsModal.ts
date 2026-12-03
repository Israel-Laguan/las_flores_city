import '../styles/hangout.css';
import { hangoutIdb, type HangoutIdbStore } from '../hangout/hangoutIdb';

/**
 * Browser-only modal for storing AI API credentials & custom prompt overrides
 * exclusively in IndexedDB (never sent to Las Flores servers).
 */
export class HangoutSettingsModal {
  private dialog: HTMLDialogElement | null = null;
  private readonly idb: HangoutIdbStore;

  constructor(idb: HangoutIdbStore = hangoutIdb) {
    this.idb = idb;
  }

  async open(): Promise<void> {
    if (!this.dialog) {
      this.dialog = this.buildDialog();
      document.body.appendChild(this.dialog);
    }
    const dialog = this.dialog;
    try {
      await this.populate(dialog);
      if (this.dialog !== dialog) return;
      this.setStatus('');
    } catch (err) {
      if (this.dialog !== dialog) return;
      this.setStatus(
        err instanceof Error ? `Failed to read IndexedDB: ${err.message}` : 'IndexedDB unavailable.',
        true,
      );
    }
    if (this.dialog !== dialog) return;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  close(): void {
    if (!this.dialog) return;
    if (typeof this.dialog.close === 'function') {
      this.dialog.close();
    } else {
      this.dialog.removeAttribute('open');
    }
  }

  private buildDialog(): HTMLDialogElement {
    const dialog = document.createElement('dialog');
    dialog.className = 'hangout-settings-dialog';
    dialog.innerHTML = `
      <div class="hangout-settings-card">
        <div class="hangout-settings-header">
          <h3>LOCAL AI HANGOUT CONFIG</h3>
          <button type="button" class="hangout-close-btn" data-action="close" aria-label="Close">×</button>
        </div>
        <p class="hangout-privacy-note">
          Stored exclusively in browser IndexedDB. Never transmitted to or persisted on Las Flores servers.
        </p>
        <label class="hangout-field-label" for="idb-ai-key">API Key (OpenAI-compatible)</label>
        <input id="idb-ai-key" type="password" class="theme-input" autocomplete="off" spellcheck="false" placeholder="sk-…" />
        <label class="hangout-field-label" for="idb-ai-base">Base URL (optional)</label>
        <input id="idb-ai-base" type="url" class="theme-input" placeholder="https://api.openai.com" />
        <label class="hangout-field-label" for="idb-ai-model">Model (optional)</label>
        <input id="idb-ai-model" type="text" class="theme-input" placeholder="gpt-4o-mini" />
        <label class="hangout-field-label" for="idb-ai-prompt">Default Prompt Override (optional)</label>
        <textarea id="idb-ai-prompt" class="theme-input hangout-textarea" rows="3" placeholder="Tone or pacing note…"></textarea>
        <div class="hangout-settings-actions">
          <button type="button" class="theme-btn" data-action="save">> SAVE TO INDEXEDDB</button>
          <button type="button" class="theme-btn" data-action="clear">> CLEAR LOCAL DATA</button>
        </div>
        <div class="status-text hangout-settings-status" role="status"></div>
      </div>
    `;

    dialog.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    dialog.querySelector('[data-action="save"]')?.addEventListener('click', () => void this.handleSave());
    dialog.querySelector('[data-action="clear"]')?.addEventListener('click', () => void this.handleClear());
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) this.close();
    });
    return dialog;
  }

  private async populate(target: HTMLDialogElement | null = this.dialog): Promise<void> {
    if (!target) return;
    const [cred, prompt] = await Promise.all([
      this.idb.getCredential(),
      this.idb.getPromptOverride('default'),
    ]);
    if (this.dialog !== target) return;
    const keyEl = target.querySelector<HTMLInputElement>('#idb-ai-key');
    const baseEl = target.querySelector<HTMLInputElement>('#idb-ai-base');
    const modelEl = target.querySelector<HTMLInputElement>('#idb-ai-model');
    const promptEl = target.querySelector<HTMLTextAreaElement>('#idb-ai-prompt');
    if (keyEl) keyEl.value = cred?.apiKey ?? '';
    if (baseEl) baseEl.value = cred?.apiBaseUrl ?? '';
    if (modelEl) modelEl.value = cred?.model ?? '';
    if (promptEl) promptEl.value = prompt?.instructions ?? '';
  }

  private setStatus(msg: string, isError = false): void {
    const el = this.dialog?.querySelector<HTMLElement>('.hangout-settings-status');
    if (!el) return;
    el.textContent = msg;
    el.style.color = isError ? 'var(--color-error)' : 'var(--color-accent)';
  }

  private validateBaseUrl(raw: string): string | null {
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      const isLocal =
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === '[::1]';
      if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
        return 'Base URL must use https:// (http:// is allowed only for localhost).';
      }
      if (parsed.search || parsed.hash) {
        return 'Base URL must not include query parameters or fragments.';
      }
      if (/\/v1\/?$/i.test(parsed.pathname)) {
        return 'Base URL should omit the trailing /v1 path.';
      }
      return null;
    } catch {
      return 'Base URL must be a valid https:// URL.';
    }
  }

  private async handleSave(): Promise<void> {
    if (!this.dialog) return;
    const apiKey = this.dialog.querySelector<HTMLInputElement>('#idb-ai-key')?.value.trim() ?? '';
    const apiBaseUrl = this.dialog.querySelector<HTMLInputElement>('#idb-ai-base')?.value.trim() ?? '';
    const model = this.dialog.querySelector<HTMLInputElement>('#idb-ai-model')?.value.trim() ?? '';
    const instructions = this.dialog.querySelector<HTMLTextAreaElement>('#idb-ai-prompt')?.value.trim() ?? '';

    if (!apiKey) {
      this.setStatus('API key is required.', true);
      return;
    }
    const urlError = this.validateBaseUrl(apiBaseUrl);
    if (urlError) {
      this.setStatus(urlError, true);
      return;
    }

    try {
      await this.idb.saveCredential({ apiKey, apiBaseUrl, model });
      if (instructions) {
        await this.idb.savePromptOverride('default', instructions);
      } else {
        await this.idb.clearPromptOverride('default');
      }
      this.setStatus('SAVED LOCALLY IN INDEXEDDB');
    } catch (err) {
      this.setStatus(
        err instanceof Error ? `Failed to save: ${err.message}` : 'Failed to save to IndexedDB.',
        true,
      );
    }
  }

  private async handleClear(): Promise<void> {
    try {
      await this.idb.clearAll();
      await this.populate();
      this.setStatus('ALL LOCAL HANGOUT DATA CLEARED');
    } catch (err) {
      this.setStatus(
        err instanceof Error ? `Failed to clear: ${err.message}` : 'Failed to clear IndexedDB.',
        true,
      );
    }
  }

  destroy(): void {
    this.close();
    this.dialog?.remove();
    this.dialog = null;
  }
}
