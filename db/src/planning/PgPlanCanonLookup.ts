// SC-M4: canon lookup for plan-time review. Extends PgContentLookup (locations/characters; it has no dialogues) with the
// planning-schema tables the Tier-2 checker can also verify against: active flags and existing scene defs.
import { queryOLTP } from '@las-flores/infra';
import type { PlanCanonLookup } from '@las-flores/api-planning';
import { PgContentLookup } from './PgContentLookup.js';

export class PgPlanCanonLookup extends PgContentLookup implements PlanCanonLookup {
  constructor(private readonly q: typeof queryOLTP = queryOLTP) {
    super(q);
  }

  async flags(slugs: readonly string[]): Promise<ReadonlySet<string>> {
    return this.slugSet('SELECT slug FROM planning.flag_definitions WHERE retired_at IS NULL AND slug = ANY($1::text[])', slugs);
  }

  async scenes(slugs: readonly string[]): Promise<ReadonlySet<string>> {
    return this.slugSet('SELECT slug FROM planning.scene_defs WHERE retired_at IS NULL AND slug = ANY($1::text[])', slugs);
  }

  private async slugSet(sql: string, slugs: readonly string[]): Promise<ReadonlySet<string>> {
    if (slugs.length === 0) return new Set();
    const { rows } = await this.q<{ slug: string }>(sql, [slugs]);
    return new Set(rows.map((r) => r.slug));
  }
}
