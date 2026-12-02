/**
 * L1 / L10: a command composes another command through `execute(doc, name, params, ctx)` (validation, kernel check, derivation guards, layer
 * locks, reconcile) or, for read-only delegation, through the guarded `ctx.registry(name).run`. Calling the `.run` of an IMPORTED command
 * definition bypasses all of that (review-architecture P1-3), so no package source may do it.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
/** The engine itself runs definitions: the guard wrapper and the mesh-view runner. */
const ENGINE = new Set(['packages/core/src/commands/guard.ts', 'packages/core/src/commands/runCommand.ts']);

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sources(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

/** Value (not type-only) names a file imports. */
function importedValues(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(/^import\s+(?!type\b)\{([^}]*)\}\s+from\s+'[^']+';/gm)) {
    for (const part of (match[1] ?? '').split(',')) {
      const name = part.trim();
      if (name === '' || name.startsWith('type ')) continue;
      names.push(name.split(/\s+as\s+/).pop() ?? name);
    }
  }
  return names;
}

/** `file:line name.run(` for every imported value whose `.run(` is called. */
function rawRunCalls(file: string, text: string): string[] {
  const imported = new Set(importedValues(text));
  const hits: string[] = [];
  text.split('\n').forEach((line, index) => {
    for (const match of line.matchAll(/\b([A-Za-z_$][\w$]*)\.run\(/g)) {
      if (imported.has(match[1] ?? '')) hits.push(`${file}:${index + 1} ${match[1]}.run(`);
    }
  });
  return hits;
}

describe('commands compose other commands through execute, never an imported definition’s raw run', () => {
  it('the scanner flags an imported definition and ignores type imports and local values', () => {
    const text = [
      "import { addBranch } from './addBranch';",
      "import type { checkPurlins } from './purlinCheckRun';",
      'const a = addBranch.run(doc, {});',
      'const b = engine.run(input, op);',
      'type P = Parameters<typeof checkPurlins.run>;',
    ].join('\n');
    expect(rawRunCalls('x.ts', text)).toEqual(['x.ts:3 addBranch.run(']);
  });

  it('no package source calls .run on an imported command definition', () => {
    const packagesDir = path.join(ROOT, 'packages');
    const hits = readdirSync(packagesDir)
      .map((name) => path.join(packagesDir, name, 'src'))
      .filter((dir) => {
        try {
          return readdirSync(dir).length > 0;
        } catch {
          return false;
        }
      })
      .flatMap(sources)
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      .filter((file) => !ENGINE.has(file))
      .flatMap((file) => rawRunCalls(file, readFileSync(path.join(ROOT, file), 'utf8')));
    expect(hits).toEqual([]);
  });
});
