import { describe, expect, it } from 'vitest';
import { CONVENTIONS_GUIDE } from '@protocol/guide';

describe('llull guide: S3D interop section (FR-S3D-26)', () => {
  const section = CONVENTIONS_GUIDE.slice(CONVENTIONS_GUIDE.indexOf('## 27. Smart 3D interop'));

  it('is composed into the full guide after the material section', () => {
    expect(CONVENTIONS_GUIDE.indexOf('## 27. Smart 3D interop')).toBeGreaterThan(CONVENTIONS_GUIDE.indexOf('## 26. Material selection'));
  });

  it('names the routes, the layers and the minimal plan', () => {
    for (const text of ['set_s3d_profile', 'import_s3d_mapping', 'check_s3d_export', 'export_s3d_package', 'export_cis2', 'export_sdnf'])
      expect(section).toContain(text);
    for (const layer of ['L0', 'L1', 'L2', 'L3', 'L4']) expect(section).toContain(layer);
  });

  it('does not oversell PCF, DEXPI or IFC 4.3', () => {
    expect(section).toMatch(/PCF is a HAND-OFF/);
    expect(section).toMatch(/no documented DEXPI import/);
    expect(section).toMatch(/never IFC4X3/);
    expect(section).toMatch(/OQ-S3D-01/);
  });
});
