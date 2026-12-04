// Placeholder text ("TODO: Add description") is skeleton output. Nothing fills it in any more (the LLM fill
// pass was retired in SC-903), so it must be caught before it reaches content YAML.
const PLACEHOLDER = /^\s*TODO\b/;

/**
 * Dotted/indexed paths of every string leaf in `value` that is a TODO placeholder.
 * No depth cap (a cap would let a deeply nested TODO through); YAML aliases can make a graph cyclic or shared,
 * so each object is visited once and revisits are skipped, which also bounds the work.
 */
export function findPlaceholderPaths(value: unknown, path = '', seen: WeakSet<object> = new WeakSet()): string[] {
  if (typeof value === 'string') return PLACEHOLDER.test(value) ? [path || '(root)'] : [];
  if (value === null || typeof value !== 'object') return [];
  if (seen.has(value)) return [];
  seen.add(value);
  const entries: Array<[string, unknown]> = Array.isArray(value)
    ? value.map((v, i) => [`[${i}]`, v])
    : Object.entries(value as Record<string, unknown>);
  return entries.flatMap(([k, v]) => {
    const next = path === '' ? k : k.startsWith('[') ? `${path}${k}` : `${path}.${k}`;
    return findPlaceholderPaths(v, next, seen);
  });
}
