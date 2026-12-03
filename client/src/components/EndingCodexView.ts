import '../styles/view.css';
import '../styles/codex.css';
import {
  buildCodexSummary,
  filterCodexEntries,
  formatSeasonClock,
  type CodexSummary,
} from '../codex/codexModel';
import { ENDING_KINDS, ENDING_KIND_META, type EndingKind } from '../codex/endingCatalog';
import { navigateTo } from '../router';
import * as api from '../utils/api';
import { getEndingCodex, type DiscoveredEndingDTO } from '../utils/runtimeApi';

export interface EndingCodexViewOptions {
  currentDay?: number;
  fetchEndings?: () => Promise<DiscoveredEndingDTO[]>;
  fetchCurrentDay?: () => Promise<number | null>;
}

/**
 * Season Ending Codex UI (#166) mounted at /main/codex.
 * Displays N&M LTD Urban Experience Program day counter, discovered/total progress,
 * category filters, and unlocked vs locked ('???') ending cards.
 */
export class EndingCodexView {
  private readonly container: HTMLDivElement;
  private currentDay: number;
  private readonly hasExplicitDay: boolean;
  private readonly fetchEndings: () => Promise<DiscoveredEndingDTO[]>;
  private readonly fetchCurrentDay: () => Promise<number | null>;
  private activeFilter: EndingKind | 'all' = 'all';
  private summary: CodexSummary = buildCodexSummary([]);
  private viewEl: HTMLDivElement | null = null;
  private destroyed = false;
  private boundClick: ((e: MouseEvent) => void) | null = null;

  constructor(container: HTMLDivElement, opts: EndingCodexViewOptions = {}) {
    this.container = container;
    this.hasExplicitDay = opts.currentDay !== undefined;
    this.currentDay = opts.currentDay ?? 1;
    this.fetchEndings = opts.fetchEndings ?? getEndingCodex;
    this.fetchCurrentDay =
      opts.fetchCurrentDay ??
      (async () => {
        try {
          const state = await api.getPlayerState();
          const day = state?.data?.currentDay;
          return typeof day === 'number' ? day : null;
        } catch {
          return null;
        }
      });
    this.container.innerHTML = '';
    this.viewEl = this.buildShell();
    this.container.appendChild(this.viewEl);
    this.bindEvents();
    void this.load();
  }

  private buildShell(): HTMLDivElement {
    const view = document.createElement('div');
    view.className = 'view-terminal codex-view';
    view.innerHTML = `
      <div class="codex-header">
        <h2>ENDING CODEX — URBAN EXPERIENCE PROGRAM</h2>
        <span class="codex-season-clock">${formatSeasonClock(this.currentDay)}</span>
      </div>
      <div class="codex-progress-row">
        <span class="codex-progress-label">LOADING CODEX…</span>
        <div class="codex-progress-track"><div class="codex-progress-fill" style="width:0%"></div></div>
      </div>
      <div class="codex-filters" role="group" aria-label="Ending categories"></div>
      <div class="codex-grid"></div>
      <div class="codex-unmapped" hidden></div>
      <button class="view-back-btn" data-action="back">> BACK</button>
    `;
    return view;
  }

  private bindEvents(): void {
    this.boundClick = (e: MouseEvent) => {
      const btn = (e.target as HTMLElement).closest('button');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      if (action === 'back') {
        navigateTo('/main');
        return;
      }
      const filter = btn.getAttribute('data-filter') as EndingKind | 'all' | null;
      if (filter) {
        this.activeFilter = filter;
        this.syncFilterSelection();
        this.renderGrid();
      }
    };
    this.viewEl?.addEventListener('click', this.boundClick);
  }

  async load(): Promise<void> {
    if (!this.hasExplicitDay) {
      void this.refreshCurrentDay();
    }

    let endings: DiscoveredEndingDTO[] | null = null;
    try {
      endings = await this.fetchEndings();
    } catch (err) {
      console.warn('[EndingCodexView] Failed to fetch endings:', err);
    }
    if (this.destroyed) return;

    if (endings === null) {
      this.summary = buildCodexSummary([]);
      this.renderProgress('Runtime Codex offline — showing local catalog.');
    } else {
      this.summary = buildCodexSummary(endings);
      this.renderProgress();
    }
    this.renderFilters();
    this.renderGrid();
    this.renderUnmapped();
  }

  private async refreshCurrentDay(): Promise<void> {
    try {
      const freshDay = await this.fetchCurrentDay();
      if (this.destroyed || freshDay === null) return;
      this.currentDay = freshDay;
      const clockEl = this.container.querySelector('.codex-season-clock');
      if (clockEl) clockEl.textContent = formatSeasonClock(this.currentDay);
    } catch {
      // Keep default day if player state is temporarily unavailable.
    }
  }

  private renderProgress(offlineNote?: string): void {
    const label = this.container.querySelector('.codex-progress-label');
    const fill = this.container.querySelector<HTMLElement>('.codex-progress-fill');
    if (label) {
      label.textContent = offlineNote
        ? offlineNote
        : `${this.summary.discoveredCount} / ${this.summary.totalCount} DISCOVERED (${this.summary.completionPercent}%)`;
    }
    if (fill) {
      fill.style.width = offlineNote ? '0%' : `${this.summary.completionPercent}%`;
    }
  }

  private renderFilters(): void {
    const bar = this.container.querySelector('.codex-filters');
    if (!bar) return;
    bar.innerHTML = '';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `codex-filter-btn ${this.activeFilter === 'all' ? 'active' : ''}`;
    allBtn.setAttribute('data-filter', 'all');
    allBtn.setAttribute('aria-pressed', String(this.activeFilter === 'all'));
    allBtn.textContent = `ALL (${this.summary.discoveredCount}/${this.summary.totalCount})`;
    bar.appendChild(allBtn);

    for (const kind of ENDING_KINDS) {
      const counts = this.summary.countsByKind[kind];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `codex-filter-btn ${this.activeFilter === kind ? 'active' : ''}`;
      btn.setAttribute('data-filter', kind);
      btn.setAttribute('aria-pressed', String(this.activeFilter === kind));
      btn.textContent = `${ENDING_KIND_META[kind].label.toUpperCase()} (${counts.discovered}/${counts.total})`;
      bar.appendChild(btn);
    }
  }

  private syncFilterSelection(): void {
    const buttons = this.container.querySelectorAll<HTMLButtonElement>('.codex-filter-btn');
    for (const btn of buttons) {
      const isActive = btn.getAttribute('data-filter') === this.activeFilter;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }
  }

  private renderGrid(): void {
    const grid = this.container.querySelector('.codex-grid');
    if (!grid) return;
    grid.innerHTML = '';

    const entries = filterCodexEntries(this.summary.entries, this.activeFilter);
    for (const entry of entries) {
      const card = document.createElement('div');
      card.className = `codex-card ${entry.unlocked ? 'unlocked' : 'locked'}`;

      const badge = document.createElement('div');
      badge.className = 'codex-card-kind';
      badge.textContent = ENDING_KIND_META[entry.kind].label.toUpperCase();

      const title = document.createElement('div');
      title.className = 'codex-card-title';
      title.textContent = entry.unlocked ? entry.title : '???';

      const meta = document.createElement('div');
      meta.className = 'codex-card-meta';
      meta.textContent = entry.unlocked
        ? `${entry.characterId} · Unlocked ${entry.firstUnlockedAt?.slice(0, 10) ?? ''}`
        : `${entry.characterId} · Locked`;

      card.append(badge, title, meta);
      grid.appendChild(card);
    }
  }

  private renderUnmapped(): void {
    const section = this.container.querySelector<HTMLElement>('.codex-unmapped');
    if (!section) return;
    section.innerHTML = '';
    const extra = this.summary.unmappedDiscoveries;
    if (extra.length === 0) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    const heading = document.createElement('h3');
    heading.className = 'codex-unmapped-title';
    heading.textContent = 'ADDITIONAL DISCOVERIES';
    section.appendChild(heading);

    const list = document.createElement('div');
    list.className = 'codex-grid';
    for (const item of extra) {
      const card = document.createElement('div');
      card.className = 'codex-card unlocked';
      const title = document.createElement('div');
      title.className = 'codex-card-title';
      title.textContent = item.endingId;
      const meta = document.createElement('div');
      meta.className = 'codex-card-meta';
      meta.textContent = `${item.characterId} · Unlocked ${item.firstUnlockedAt?.slice(0, 10) ?? ''}`;
      card.append(title, meta);
      list.appendChild(card);
    }
    section.appendChild(list);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.boundClick && this.viewEl) {
      this.viewEl.removeEventListener('click', this.boundClick);
    }
    this.viewEl = null;
    this.container.innerHTML = '';
  }
}
