// Placeholder text ("TODO: Add description") is skeleton output. Nothing fills it in any more (the LLM fill
// pass was retired in SC-903), so it must be caught before it reaches content YAML.
const PLACEHOLDER = /^\s*TODO\b/;
const MAX_DEPTH = 20;

/** Dotted/indexed paths of every string leaf in `value` that is a TODO placeholder. */
export function findPlaceholderPaths(value: unknown, path = '', depth = 0): string[] {
  if (typeof value === 'string') return PLACEHOLDER.test(value) ? [path || '(root)'] : [];
  if (depth >= MAX_DEPTH || value === null || typeof value !== 'object') return [];
  const entries: Array<[string, unknown]> = Array.isArray(value)
    ? value.map((v, i) => [`[${i}]`, v])
    : Object.entries(value as Record<string, unknown>);
  return entries.flatMap(([k, v]) => {
    const next = path === '' ? k : k.startsWith('[') ? `${path}${k}` : `${path}.${k}`;
    return findPlaceholderPaths(v, next, depth + 1);
  });
}
