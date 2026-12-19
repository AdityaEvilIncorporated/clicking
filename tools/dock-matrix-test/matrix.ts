/**
 * Dock combinations for the matrix: all on, all off, and each dock alone (deduplicated, so with one
 * dock "all on" and "alone" collapse into one case).
 */
export function dockCombinations(ids: readonly string[]): { name: string; enabled: string[] }[] {
  const out: { name: string; enabled: string[] }[] = [
    { name: 'all on', enabled: [...ids] },
    { name: 'all off', enabled: [] },
    ...ids.map((id) => ({ name: `${id} alone`, enabled: [id] })),
  ];
  const seen = new Set<string>();
  return out.filter((c) => {
    const key = [...c.enabled].sort().join(',');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
