#!/usr/bin/env node
// `pnpm dock:new <id>` — stub. The real generator (manifest, api/, ui/, db/, tests/) lands in T-006.
const id = process.argv[2];
console.error(
  `dock:new${id ? ` ${id}` : ''}: not implemented yet (T-006). Do not hand-wire docks (AGENTS.md A1.1).`,
);
process.exit(1);
