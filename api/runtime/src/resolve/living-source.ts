// api/runtime/src/resolve/living-source.ts
// #166: Port for reading compiled EventCard, Ending, and Season definitions at runtime.

import type { Ending, EventCard, Season } from '@las-flores/api-contracts';

export interface LivingContentSource {
  listEventCards(): Promise<EventCard[]>;
  listEndings(): Promise<Ending[]>;
  getSeason?(slug: string): Promise<Season | undefined>;
}

export class InMemoryLivingContentSource implements LivingContentSource {
  private readonly cards: EventCard[];
  private readonly endings: Ending[];
  private readonly seasons: Map<string, Season>;

  constructor(data: {
    cards?: readonly EventCard[];
    endings?: readonly Ending[];
    seasons?: readonly Season[];
  } = {}) {
    this.cards = [...(data.cards ?? [])];
    this.endings = [...(data.endings ?? [])];
    this.seasons = new Map((data.seasons ?? []).map((s) => [s.slug, s]));
  }

  async listEventCards(): Promise<EventCard[]> {
    return [...this.cards];
  }

  async listEndings(): Promise<Ending[]> {
    return [...this.endings];
  }

  async getSeason(slug: string): Promise<Season | undefined> {
    return this.seasons.get(slug);
  }
}
