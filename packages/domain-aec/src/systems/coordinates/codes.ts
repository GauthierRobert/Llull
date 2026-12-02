/** Stable refusal codes of the coordinate commands (TR-S3P-09) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  CRD_UNITS_UNSUPPORTED: 'Coordinate systems work in a mm document: set_units mm.',
  CRD_NAME_DUPLICATE: 'Names are unique per kind (system, elevation plane, radial grid): choose another name.',
  CRD_SYSTEM_UNKNOWN: 'Pass the id or name of a system made by define_coordinate_system (list_coordinate_systems lists them).',
  CRD_INPUT_INVALID:
    'Give points [[x, y, z], ...] or objectIds (equipment tags / element ids); objectIds are world positions and cannot be combined with toWorld.',
  CRD_OBJECT_UNKNOWN: 'Name existing equipment (its mark) or a building element id.',
  CRD_GRID_INVALID:
    'Give at least one angle and one radius > 0, one label per angle when labels are given, and no duplicate angles, radii or labels.',
  CRD_GRID_UNKNOWN: 'Pass the id or name of a radial grid made by add_radial_grid.',
  CRD_PLANE_UNKNOWN: 'Pass an elevation plane id or name made by add_elevation_plane, or a number (mm).',
  CRD_GRID_POINT_INVALID:
    'Pick an angle (angleDeg or angleLabel) and a radius that are lines / circles of the grid (list_coordinate_systems shows them).',
};

export const refuseCoordinates = tableRejection(REMEDIATION);
