/** Stable refusal codes of the coordinate commands (TR-S3P-09) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  CRD_UNITS_UNSUPPORTED: 'Coordinate systems work in a mm document: set_units mm.',
  CRD_NAME_DUPLICATE: 'Names are unique per kind (system, elevation plane, radial grid): choose another name.',
  CRD_SYSTEM_UNKNOWN: 'Pass the id or name of a system made by define_coordinate_system (list_coordinate_systems lists them).',
  CRD_FRAME_UNKNOWN:
    'Pass the id or name of a frame: a system (define_coordinate_system), ship frames (define_ship_frames), an alignment (define_alignment_frame) or "map" (define_map_conversion, or set_site_crs); list_coordinate_systems lists them.',
  CRD_FRAME_INVALID:
    'Ship frames need exactly one of spacingMm and spacingTable (first row fromFrame 0, then increasing, spacing > 0); an alignment frame needs line / arc segments with length > 0, radius > 0 and either its own geometry or a civilAlignment, not both.',
  CRD_ACTIVE_UNSUPPORTED:
    'The active frame is a ship, alignment or map frame, which this command cannot read its values in: pass system (a coordinate system id / name) or "world", or clear it with set_active_coordinate_system.',
  CRD_ALIGNMENT_UNKNOWN:
    'Pass the id of an alignment made by add_alignment (civil), or define the geometry here with start, azimuthDeg and segments.',
  CRD_MAP_INVALID:
    'Give eastings and northings (metres) with a non-zero x axis vector (xAxisAbscissa, xAxisOrdinate) and scale > 0, or fromSiteCrs true after set_site_crs.',
  CRD_INPUT_INVALID:
    'Give points [[x, y, z], ...] or objectIds (equipment tags / element ids), or stationOffset (alignment frames) / frameOffsets (ship frames) for frame -> world; objectIds are world positions and cannot be combined with toWorld; name one frame (frame, or system as an alias), or set an active one.',
  CRD_OBJECT_UNKNOWN: 'Name existing equipment (its mark) or a building element id.',
  CRD_GRID_INVALID:
    'Give at least one angle and one radius > 0, one label per angle when labels are given, and no duplicate angles, radii or labels.',
  CRD_GRID_IMPORT_INVALID:
    'Give exactly one of csv (text) and xlsxBase64 (a workbook from export_grid): header table, name, label, x1, y1, x2, y2, value, system; table is axis, plane, radial, angle or radius; numbers are finite mm / degrees; nothing is applied on a bad row.',
  CRD_RELATIVE_INVALID:
    'A relative point needs relativeTo with exactly one of object (mark / element id), port (port id), gridPoint (a radial grid line x circle) or previous (an earlier point of the same list), and an offset of 2-3 finite numbers; alignment frames cannot carry offsets.',
  CRD_GRID_UNKNOWN: 'Pass the id or name of a radial grid made by add_radial_grid.',
  CRD_PLANE_UNKNOWN: 'Pass an elevation plane id or name made by add_elevation_plane, or a number (mm).',
  CRD_GRID_POINT_INVALID:
    'Pick an angle (angleDeg or angleLabel) and a radius that are lines / circles of the grid (list_coordinate_systems shows them).',
};

export const refuseCoordinates = tableRejection(REMEDIATION);
