// Approving or amending a plan that has graph deltas rebuilds it from those deltas.
// They describe only what was changed in the graph, so the items the author wrote are
// kept aside in `_meta.authored` and added back on every rebuild. Starting from the
// author's own copy each time is what lets a discarded delta stay discarded.

import { CONTENT_TYPE_TO_NODE_TYPE, type ContentPlan } from '@las-flores/shared';
import { PlanStatusError } from './errors.js';

type AuthoredPart = Pick<ContentPlan, 'items' | 'links'>;

/** Whether the graph wrote this snapshot. Older LLM outlines also set `scaffolded_at`, with an `outline_source`. */
function isGraphBuilt({ _meta }: ContentPlan): boolean {
  return !!_meta?.plan_revision || (!!_meta?.scaffolded_at && !_meta.outline_source);
}

/** The part of a stored plan that did not come from the graph. */
function authoredPart(stored: ContentPlan): AuthoredPart {
  if (stored._meta?.authored) return stored._meta.authored;
  if (!isGraphBuilt(stored)) return { items: stored.items, links: stored.links };
  // An item missing from the graph here was discarded, unless the graph cannot hold its type.
  const items = stored.items.filter((i) => !CONTENT_TYPE_TO_NODE_TYPE[i.type]);
  const ids = new Set(items.map((i) => i.id));
  return { items, links: stored.links.filter((l) => ids.has(l.fromItem) || ids.has(l.toItem)) };
}

/** Mark everything in a plan the author just saved as theirs, or a later rebuild would take it for the graph's. */
export function withAuthorOwnership(plan: ContentPlan): ContentPlan {
  if (!isGraphBuilt(plan) && !plan._meta?.authored) return plan;
  return { ...plan, _meta: { ...plan._meta, authored: { items: plan.items, links: plan.links } } };
}

/** Deep-merge object-valued fields; arrays and scalars replace the existing value. */
export function deepMergeObjects(
  base: Record<string, any>,
  override: Record<string, any>,
): Record<string, any> {
  const result: Record<string, any> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const existing = result[key];
    if (
      value && typeof value === 'object' && !Array.isArray(value) &&
      existing && typeof existing === 'object' && !Array.isArray(existing)
    ) {
      result[key] = deepMergeObjects(existing, value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Add the author's items and links from the stored plan to a plan rebuilt from the
 * graph. Where both hold an item, the graph's changes go on top of the author's.
 * Throws `PlanStatusError` when an authored link needs a discarded item.
 */
export function addAuthoredItems(graphPlan: ContentPlan, stored: ContentPlan): ContentPlan {
  const authored = authoredPart(stored);
  if (authored.items.length === 0) return graphPlan;

  // The rebuild gives items new ids, so match them by identity.
  const graphItemFor = (old: ContentPlan['items'][number]) => graphPlan.items.find((i) => i.id === old.id
    || (i.type === old.type && (i.slug === old.slug || (old.entity_id !== undefined && i.entity_id === old.entity_id))));
  const known = [...authored.items, ...stored.items];
  const nameOf = (id: string) => known.find((i) => i.id === id)?.name ?? id;
  const newId = (id: string, neededBy: string): string => {
    const old = known.find((i) => i.id === id);
    const match = (old && graphItemFor(old)) ?? authored.items.find((i) => i.id === id);
    if (!match) {
      throw new PlanStatusError(`"${neededBy}" is linked to "${nameOf(id)}", which is not among this plan's graph changes and would be lost. Add it to the graph, or discard the plan's graph changes, then retry.`);
    }
    return match.id;
  };

  const items = [...graphPlan.items];
  for (const old of authored.items) {
    const dependsOn = old.dependsOn.map((id) => newId(id, old.name));
    const graphItem = graphItemFor(old);
    if (graphItem) {
      items[items.indexOf(graphItem)] = {
        ...old, ...graphItem, fields: deepMergeObjects(old.fields, graphItem.fields), assetNeeds: old.assetNeeds, dependsOn,
      };
    } else {
      // The stored copy also has what an earlier run added, such as picked drafts.
      items.push({ ...(stored.items.find((i) => i.id === old.id) ?? old), dependsOn });
    }
  }
  const links = authored.links.map((l) => ({
    ...l, fromItem: newId(l.fromItem, nameOf(l.toItem)), toItem: newId(l.toItem, nameOf(l.fromItem)),
  }));
  return { ...graphPlan, items, links: [...graphPlan.links, ...links], _meta: { ...graphPlan._meta, authored } };
}

/** The plan as it stands with every graph change discarded, or the same object if the graph never rebuilt it. */
export function withoutGraphChanges(stored: ContentPlan): ContentPlan {
  if (!isGraphBuilt(stored) && !stored._meta?.authored) return stored;
  const { items, links } = authoredPart(stored);
  const ids = new Set(items.map((i) => i.id));
  // Discarding an item also discards what linked to it.
  const authored: AuthoredPart = {
    items: items.map((i) => ({ ...i, dependsOn: i.dependsOn.filter((id) => ids.has(id)) })),
    links: links.filter((l) => ids.has(l.fromItem) && ids.has(l.toItem)),
  };
  return addAuthoredItems({ ...stored, items: [], links: [] }, { ...stored, _meta: { ...stored._meta, authored } });
}
