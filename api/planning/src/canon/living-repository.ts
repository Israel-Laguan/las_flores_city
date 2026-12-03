// api/planning/src/canon/living-repository.ts
// #166: DB-free repository ports and in-memory implementations for EventCard, Ending, and Season.

import type { Ending, EventCard, Season } from '@las-flores/api-contracts';

export interface EventCardRepository {
  list(): Promise<EventCard[]>;
}

export interface EndingRepository {
  list(): Promise<Ending[]>;
}

export interface SeasonRepository {
  list(): Promise<Season[]>;
}

export class InMemoryEventCardRepository implements EventCardRepository {
  private readonly items = new Map<string, EventCard>();
  constructor(initial: readonly EventCard[] = []) {
    for (const c of initial) this.items.set(c.slug, c);
  }
  put(card: EventCard): void {
    this.items.set(card.slug, card);
  }
  async list(): Promise<EventCard[]> {
    return [...this.items.values()];
  }
}

export class InMemoryEndingRepository implements EndingRepository {
  private readonly items = new Map<string, Ending>();
  constructor(initial: readonly Ending[] = []) {
    for (const e of initial) this.items.set(`${e.character}:${e.id}`, e);
  }
  put(ending: Ending): void {
    this.items.set(`${ending.character}:${ending.id}`, ending);
  }
  async list(): Promise<Ending[]> {
    return [...this.items.values()];
  }
}

export class InMemorySeasonRepository implements SeasonRepository {
  private readonly items = new Map<string, Season>();
  constructor(initial: readonly Season[] = []) {
    for (const s of initial) this.items.set(s.slug, s);
  }
  put(season: Season): void {
    this.items.set(season.slug, season);
  }
  async list(): Promise<Season[]> {
    return [...this.items.values()];
  }
}
