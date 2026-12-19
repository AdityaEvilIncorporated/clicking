#!/usr/bin/env node
// `pnpm dock:registry`: rewrites the generated dock registries and the apps' dock dependencies
// from the folders in docks/. Run it after a rebase that brings in another dock.
import { REPO_ROOT, writeRegistries } from './lib.mjs';

const changed = writeRegistries(REPO_ROOT);
console.log(changed.length ? `updated ${changed.join(', ')}` : 'dock registries up to date');
