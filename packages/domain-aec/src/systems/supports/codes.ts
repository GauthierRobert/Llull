/** Stable refusal codes of the support commands (gap 12 S3P-M5 §8, systems 03 SVC) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  HSP_CATALOG_INVALID:
    'Give catalog = { id, components: [{ type, dn?: [DN...], diameter?, heightMm?, leverMm?, ratedLoadN > 0, source?, massKg? }] }; types are free text (pipe_clamp, rod, beam_clamp, shoe, guide, trunnion ...).',
  HSP_ASSEMBLY_INVALID:
    'Give { id, slots: [{ role: pipe | connector | structure, componentType }] (one pipe and one structure slot at least), restraint, rule? }; every componentType must exist in an imported catalogue.',
  HSP_LINE_UNKNOWN: 'Name an existing pipeline (line number or id) or a pipe run id (create_pipeline, route_pipe).',
  HSP_ASSEMBLY_UNKNOWN: 'Define the assembly first (define_support_assembly) or pass assemblyId "byRule".',
  HSP_NO_STEEL:
    'No steel within reach at the support points: add a member above (hangers) or below (rests, guides, anchors) the pipe, or name it with memberId.',
  HSP_NO_COMPONENT_FOR_SIZE: 'Add a catalogue row of the slot component type that fits the pipe DN (dn list) or a size-independent row.',
  HSP_NO_RULE_MATCH:
    'No assembly rule matches the pipe at the support point (DN, insulation, temperature, distance to steel): add or widen an assembly rule.',
  HSP_REFERENCE_UNKNOWN:
    'Name an existing reference: an elevation plane (add_elevation_plane), a building level or slab, with the support point over the slab; or give an elevationMm.',
  HSP_REFERENCE_SIDE:
    'The reference plane is on the wrong side of the pipe: hangers need it above the pipe top, rests / guides / anchors below the pipe underside (and room for the components); change the plane or the assembly.',
  HSP_REFERENCE_INVALID: 'Give memberId (steel) or reference (plane), not both.',
  HSP_TRAPEZE_GEOMETRY:
    'The services of a trapeze must be on horizontal legs, parallel to the first one, not overlapping, and the strut must cross each of them on the leg of its alongMm.',
  HSP_TRAPEZE_SPAN: 'Every service and point load must lie within the strut span: widen spanMm or move firstOffsetMm / the loads.',
  HSP_TRAPEZE_STRUT:
    'Import a catalogue row of the strut type (import_support_catalog) with its section: sectionModulusMm3, inertiaMm4, elasticModulusMpa, allowable stress or moment.',
  HSP_POSITION_INVALID: 'Give spacing > 0 or at: [{ leg, distance }] on horizontal legs of the run, clear of the elbows.',
  HSP_SUPPORT_UNKNOWN: 'Pass a support id or mark returned by place_supports.',
  HSP_UNITS_UNSUPPORTED: 'Supports work in a mm document: set_units mm.',
  HSP_LOAD_INPUT:
    'Give contents (empty, water or { densityKgM3 }); an insulated line needs insulationDensityKgM3; source "stress" needs modelId and a map to its supports.',
};

export const refuse = tableRejection(REMEDIATION);
