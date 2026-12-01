/** Plant 11 S3D: the piping route counts lines stored by `import_pcf` (no routed run, no legacy pipe), as `export_pcf profile s3d` does. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { fixturePcf } from '../../fabrication/fabricationFixtures';

describe('check_s3d_export on imported PCF lines', () => {
  it('checks the piping route instead of refusing S3D_ROUTE_EMPTY', () => {
    const imported = execute({ ...createEmptyDocument(), units: 'mm' }, 'import_pcf', { text: fixturePcf() }).document;
    const profiled = execute(imported, 'set_s3d_profile', {}).document;
    const result = execute(profiled, 'check_s3d_export', { routes: ['piping'] });
    expect(result.summary).not.toMatch(/S3D_ROUTE_EMPTY/);
    const data = result.data as { status: string; byRoute: Record<string, unknown> };
    expect(Object.keys(data.byRoute)).toContain('piping');
    expect(['pass', 'warn', 'fail']).toContain(data.status);
  });
});
