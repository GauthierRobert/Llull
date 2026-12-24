import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { exampleStudyActions } from '@ui/studies/exampleStudy';

describe('the example study plan', () => {
  it('frames the bracket it builds, also over a camera that was looking elsewhere', () => {
    const before = execute(createEmptyDocument(), 'set_camera', { target: [0, 0, 0], distance: 12 }).document;
    const { document, summary } = execute(before, 'build_project', { actions: exampleStudyActions(before) });
    expect(summary).not.toContain('rejected');
    // The bracket spans x 0..100, z 0..80.
    expect(document.camera.target[0]).toBeCloseTo(50, 6);
    expect(document.camera.target[2]).toBeCloseTo(40, 6);
    expect(document.camera.distance).toBeGreaterThan(100);
  });
});
