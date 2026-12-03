// api/planning/src/canon/living-repository.ts
// #166: DB-free repository ports and in-memory implementations for EventCard, Ending, and Season.
// Stored as arrays so duplicate entries are preserved and caught by validateLivingContent.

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
  private readonly items: EventCard[];
  constructor(initial: readonly EventCard[] = []) {
    this.items = [...initial];
  }
  put(card: EventCard): void {
    this.items.push(card);
  }
  async list(): Promise<EventCard[]> {
    return [...this.items];
  }
}

export class InMemoryEndingRepository implements EndingRepository {
  private readonly items: Ending[];
  constructor(initial: readonly Ending[] = []) {
    this.items = [...initial];
  }
  put(ending: Ending): void {
    this.items.push(ending);
  }
  async list(): Promise<Ending[]> {
    return [...this.items];
  }
}

export class InMemorySeasonRepository implements SeasonRepository {
  private readonly items: Season[];
  constructor(initial: readonly Season[] = []) {
    this.items = [...initial];
  }
  put(season: Season): void {
    this.items.push(season);
  }
  async list(): Promise<Season[]> {
    return [...this.items];
  }
}
