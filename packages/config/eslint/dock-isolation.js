// ESLint rule: a file inside docks/<A>/ must never import from docks/<B>/.
// Docks talk only through event_outbox events or capability('...') (AGENTS.md A1.1).
import path from 'node:path';

const DOCK_PKG = /^@clinic-os\/dock-([^/]+)/;
// @clinic-os/dock-sdk is the shared SDK every dock may import, not a dock.
const SHARED_DOCK_PKGS = new Set(['sdk']);

/**
 * Returns the dock id when `relPath` (relative to the repo root, posix) is inside docks/<id>/.
 * @param {string} relPath
 * @returns {string | null}
 */
export function dockOf(relPath) {
  const parts = relPath.split('/');
  if (parts[0] === 'docks' && parts.length > 2 && parts[1]) return parts[1];
  return null;
}

/**
 * Works out which dock (if any) an import specifier points at.
 * @param {string} specifier
 * @param {string} fromFileAbs
 * @param {string} root
 * @returns {string | null}
 */
export function targetDock(specifier, fromFileAbs, root) {
  const pkg = DOCK_PKG.exec(specifier);
  if (pkg?.[1]) return SHARED_DOCK_PKGS.has(pkg[1]) ? null : pkg[1];
  let abs = null;
  if (specifier.startsWith('.')) abs = path.resolve(path.dirname(fromFileAbs), specifier);
  else if (specifier.startsWith('/')) abs = specifier;
  else if (/^(@\/|~\/)?docks\//.test(specifier))
    abs = path.join(root, specifier.replace(/^(@\/|~\/)/, ''));
  if (abs === null) return null;
  const rel = path.relative(root, abs).split(path.sep).join('/');
  if (rel.startsWith('..')) return null;
  const parts = rel.split('/');
  return parts[0] === 'docks' && parts[1] ? parts[1] : null;
}

/** @type {import('eslint').Rule.RuleModule} */
export const dockIsolation = {
  meta: {
    type: 'problem',
    docs: { description: 'Forbid one dock importing another dock' },
    schema: [],
    messages: {
      crossDock:
        "Dock '{{from}}' must not import dock '{{to}}'. Use event_outbox events or capability('...') instead.",
    },
  },
  create(context) {
    const root = context.cwd;
    const file = context.filename;
    const rel = path.relative(root, file).split(path.sep).join('/');
    const from = dockOf(rel);
    if (!from) return {};

    /** @param {any} node @param {unknown} value */
    function check(node, value) {
      if (typeof value !== 'string') return;
      const to = targetDock(value, file, root);
      if (to && to !== from) context.report({ node, messageId: 'crossDock', data: { from, to } });
    }

    return {
      ImportDeclaration: (node) => check(node.source, node.source.value),
      ExportNamedDeclaration: (node) => node.source && check(node.source, node.source.value),
      ExportAllDeclaration: (node) => check(node.source, node.source.value),
      ImportExpression: (node) =>
        node.source.type === 'Literal' && check(node.source, node.source.value),
      CallExpression: (node) => {
        if (
          node.callee.type === 'Identifier' &&
          node.callee.name === 'require' &&
          node.arguments[0]?.type === 'Literal'
        )
          check(node.arguments[0], node.arguments[0].value);
      },
    };
  },
};

export default {
  meta: { name: 'clinic-os' },
  rules: { 'dock-isolation': dockIsolation },
};
