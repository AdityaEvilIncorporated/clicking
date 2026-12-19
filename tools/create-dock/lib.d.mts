// Types for lib.mjs (used by tools/manifest-lint and tests).
export const REPO_ROOT: string;
export const DOCK_ID: RegExp;
export const TIERS: readonly string[];
export function validateId(id: unknown): string | null;
export interface DockNames {
  id: string;
  pascal: string;
  snake: string;
  name: string;
  table: string;
  pkg: string;
}
export function namesFor(id: string, displayName?: string): DockNames;
export function dockFiles(
  n: DockNames,
  opts?: { tier?: string; description?: string },
): Record<string, string>;
export function listDocks(root?: string): string[];
export function renderRegistries(ids: readonly string[]): { server: string; web: string };
export const REGISTRY_PATHS: { server: string; web: string };
export const REGISTRY_APPS: readonly string[];
export function writeRegistries(root?: string): string[];
export function staleRegistries(root?: string): string[];
export function createDock(
  root: string,
  id: string,
  opts?: { name?: string; tier?: string; description?: string },
): { dir: string; files: string[] };
