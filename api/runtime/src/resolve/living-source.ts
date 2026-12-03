// api/runtime/src/resolve/living-source.ts
// #166: Port for reading compiled EventCard, Ending, and Season definitions at runtime.

import type { Ending, EventCard, Season } from '@las-flores/api-contracts';

export interface LivingContentSource {
  listEventCards(): Promise<EventCard[]>;
  listEndings(): Promise<Ending[]>;
  getSeason(slug: string): Promise<Season | undefined>;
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
    this.cards = (data.cards ?? []).map((c) => structuredClone(c));
    this.endings = (data.endings ?? []).map((e) => structuredClone(e));
    this.seasons = new Map();
    for (const s of data.seasons ?? []) {
      if (this.seasons.has(s.slug)) {
        throw new Error(`InMemoryLivingContentSource: duplicate season slug '${s.slug}'`);
      }
      this.seasons.set(s.slug, structuredClone(s));
    }
  }

  async listEventCards(): Promise<EventCard[]> {
    return this.cards.map((c) => structuredClone(c));
  }

  async listEndings(): Promise<Ending[]> {
    return this.endings.map((e) => structuredClone(e));
  }

  async getSeason(slug: string): Promise<Season | undefined> {
    const s = this.seasons.get(slug);
    return s ? structuredClone(s) : undefined;
  }
}
