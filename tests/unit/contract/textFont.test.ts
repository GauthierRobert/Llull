import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// drei <Text> without `font` makes troika fetch its default font from a CDN: offline, or refused by the app's content security policy, the
// label suspends forever. Even with the font it suspends once while loading, and under the scene's shared <Suspense> that discards the
// whole first render of a big plant. Viewport labels therefore go through LabelText (own font + own boundary), never drei <Text> directly.
const VIEWPORTS = 'src/ui/viewport';
const LABEL_TEXT = join(VIEWPORTS, 'LabelText.tsx');

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

/** Does the source import drei's `Text` (alone or among other names)? */
function importsDreiText(source: string): boolean {
  return [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'@react-three\/drei'/g)].some((match) =>
    (match[1] ?? '').split(',').some((name) => name.trim() === 'Text'),
  );
}

describe('viewport labels', () => {
  it('draw drei <Text> only through LabelText', () => {
    const offenders = tsxFiles(VIEWPORTS).filter((file) => file !== LABEL_TEXT && importsDreiText(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('LabelText sets the self-hosted font inside its own Suspense', () => {
    const source = readFileSync(LABEL_TEXT, 'utf8');
    expect(source).toMatch(/<Suspense fallback=\{null\}>\s*<Text font=\{TEXT_FONT_URL\}/);
  });

  it('spots drei Text in a combined import', () => {
    expect(importsDreiText("import { Billboard, Text } from '@react-three/drei';")).toBe(true);
    expect(importsDreiText("import { Billboard, TextMesh } from '@react-three/drei';")).toBe(false);
  });
});
