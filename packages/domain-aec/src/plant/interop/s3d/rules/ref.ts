/** S3D-REF-nn rules (plant 11 S3D, TECHNICAL_SPEC §6): the reference IFC, read from the parsed text (`views/ifcRoute.ts`). */

import { ifcRouteOf } from '../views/ifcRoute';
import type { IfcProductFact } from '../views/ifcParse';
import { defineRule } from './define';
import type { S3dGrade, S3dHit, S3dRule, S3dRuleView } from './types';
import { DEFAULT_S3D_PROFILE, type S3dSeverity } from '../model';
import type { S3dLayer } from './types';

const LISTED = 50;
const GUID = /^[0-9A-Za-z_$]{22}$/;

interface Spec {
  readonly n: number;
  readonly code: string;
  readonly layer: S3dLayer;
  readonly severity: S3dSeverity;
  readonly grade: S3dGrade;
  readonly sources?: readonly string[];
  readonly fixHint: string;
  readonly check: S3dRule['check'];
}

const rule = (spec: Spec): S3dRule =>
  defineRule({
    id: `S3D-REF-${String(spec.n).padStart(2, '0')}`,
    code: spec.code,
    routes: ['reference'],
    layer: spec.layer,
    severity: spec.severity,
    grade: spec.grade,
    ...(spec.sources === undefined ? {} : { sources: spec.sources }),
    fixHint: spec.fixHint,
    check: spec.check,
  });

const label = (product: IfcProductFact): string => (product.name === '' ? product.guid : `${product.name} (${product.guid})`);

/** One hit listing the first products (a rule never floods the report with one finding per product). */
function productsHit(what: string, products: readonly IfcProductFact[]): readonly S3dHit[] {
  if (products.length === 0) return [];
  const shown = products.slice(0, LISTED);
  return [
    {
      ids: shown.map((product) => product.guid),
      message: `${products.length} product(s) ${what}: ${shown.slice(0, 5).map(label).join(', ')}${products.length > 5 ? ', ...' : ''}`,
    },
  ];
}

const withRoute =
  (check: (route: NonNullable<ReturnType<typeof ifcRouteOf>>, view: S3dRuleView) => readonly S3dHit[]): S3dRule['check'] =>
  (view) => {
    const route = ifcRouteOf(view);
    return route === null ? [] : check(route, view);
  };

export const REF_RULES: readonly S3dRule[] = [
  rule({
    n: 1,
    code: 'S3D_REF_SCHEMA',
    layer: 'L0',
    severity: 'error',
    grade: 'B',
    sources: ['S7', 'S9'],
    fixHint: 'write the reference IFC as IFC4 (or IFC2X3) and set profile.ifc.schema to the same value',
    check: withRoute(({ facts }, view) => {
      const wanted = view.s3d?.profile.ifc.schema ?? 'IFC4';
      return facts.schema === wanted && (facts.schema === 'IFC4' || facts.schema === 'IFC2X3')
        ? []
        : [{ paths: ['FILE_SCHEMA'], message: `FILE_SCHEMA is "${facts.schema}", the profile asks for ${wanted} (IFC4 or IFC2X3 only)` }];
    }),
  }),
  rule({
    n: 2,
    code: 'S3D_REF_ENTITY_SCHEMA',
    layer: 'L0',
    severity: 'error',
    grade: 'L',
    fixHint: 'remove the IFC4X3-only entities (IfcFacility, IfcFacilityPart...) or keep plant hierarchy out of the reference IFC',
    check: withRoute(({ facts }) =>
      Object.keys(facts.foreign).length === 0
        ? []
        : [
            {
              paths: Object.keys(facts.foreign),
              message: `entities not in the IFC4 schema: ${Object.entries(facts.foreign)
                .map(([name, count]) => `${name} x${count}`)
                .join(', ')}`,
            },
          ],
    ),
  }),
  rule({
    n: 3,
    code: 'S3D_REF_UNITS',
    layer: 'L0',
    severity: 'error',
    grade: 'L',
    fixHint: 'write exactly one length unit in the IfcUnitAssignment',
    check: withRoute(({ facts }) =>
      facts.lengthUnits === 1
        ? []
        : [{ paths: ['IFCUNITASSIGNMENT'], message: `${facts.lengthUnits} length units in the unit assignment (exactly one is needed)` }],
    ),
  }),
  rule({
    n: 4,
    code: 'S3D_REF_NAME_EMPTY',
    layer: 'L1',
    severity: 'warning',
    grade: 'C',
    sources: ['S10'],
    fixHint: 'give the element a mark or a plant tag (assign_plant_object): Name is the tag, else the mark, else the id',
    check: withRoute(({ facts }) =>
      productsHit(
        'with a body have an empty Name',
        facts.products.filter((product) => product.hasBody && product.name === ''),
      ),
    ),
  }),
  rule({
    n: 5,
    code: 'S3D_REF_GUID',
    layer: 'L4',
    severity: 'error',
    grade: 'A',
    sources: ['08 S2', 'S3'],
    fixHint: 'report a writer bug: GlobalIds must be unique and 22 characters of the IFC base-64 alphabet',
    check: withRoute(({ facts }) => {
      const seen = new Set<string>();
      const duplicate = new Set<string>();
      for (const guid of facts.guids) (seen.has(guid) ? duplicate : seen).add(guid);
      const bad = facts.guids.filter((guid) => !GUID.test(guid));
      return bad.length + duplicate.size === 0
        ? []
        : [
            {
              ids: [...new Set([...bad, ...duplicate])].slice(0, LISTED),
              message: `${bad.length} malformed and ${duplicate.size} duplicated GlobalId(s)`,
            },
          ];
    }),
  }),
  rule({
    n: 6,
    code: 'S3D_REF_NO_BODY',
    layer: 'L1',
    severity: 'warning',
    grade: 'L',
    fixHint: 'a product without a body is imported as a placeholder: give the element geometry or accept it as a data-only object',
    check: withRoute(({ facts }) =>
      productsHit(
        'have no body representation',
        facts.products.filter((product) => !product.hasBody && !product.partsHaveBody),
      ),
    ),
  }),
  rule({
    n: 7,
    code: 'S3D_REF_OPEN_BODY',
    layer: 'L1',
    severity: 'warning',
    grade: 'C',
    fixHint: 'close the tessellated body and remove zero-area triangles before export',
    check: withRoute(({ facts }) =>
      productsHit(
        'have an open tessellated body or zero-area triangles',
        facts.products.filter((product) => product.open || product.zeroAreaFacets > 0),
      ),
    ),
  }),
  rule({
    n: 8,
    code: 'S3D_REF_FACETS',
    layer: 'L2',
    severity: 'warning',
    grade: 'B',
    sources: ['S13'],
    fixHint: 'simplify the body or raise profile.ifc.maxFacetsPerProduct: tessellated reference models slow interference checks',
    check: withRoute(({ facts }, view) => {
      const limit = (view.s3d?.profile ?? DEFAULT_S3D_PROFILE).ifc.maxFacetsPerProduct;
      return productsHit(
        `exceed ${limit} facets`,
        facts.products.filter((product) => product.facets > limit),
      );
    }),
  }),
  rule({
    n: 9,
    code: 'S3D_REF_PSET_COMPLEX',
    layer: 'L2',
    severity: 'info',
    grade: 'C',
    sources: ['S10'],
    fixHint: 'nothing to fix: the writer joined the values into one label with "; " (single-value properties only)',
    check: withRoute(({ facts }) =>
      facts.joinedProperties.length === 0
        ? []
        : [
            {
              paths: facts.joinedProperties.slice(0, LISTED),
              message: `${facts.joinedProperties.length} property value(s) were simplified to a single label`,
            },
          ],
    ),
  }),
  rule({
    n: 10,
    code: 'S3D_REF_PROXY',
    layer: 'L2',
    severity: 'info',
    grade: 'C',
    fixHint: 'classify the equipment (assign_plant_object) with a class that has an IFC4 mapping (IfcTank, IfcPump...) to avoid a proxy',
    check: withRoute(({ facts }) => productsHit('are equipment written as IfcBuildingElementProxy', facts.proxies)),
  }),
  rule({
    n: 11,
    code: 'S3D_REF_NO_STYLE',
    layer: 'L2',
    severity: 'info',
    grade: 'C',
    fixHint: 'nothing to fix: the reference model carries no surface styles; colour the objects in Smart 3D',
    check: withRoute(({ facts }) =>
      productsHit(
        'have a body without a surface style (colour)',
        facts.products.filter((product) => product.hasBody && !product.styled),
      ),
    ),
  }),
  rule({
    n: 12,
    code: 'S3D_REF_GEOREF_IGNORED',
    layer: 'L2',
    severity: 'info',
    grade: 'C',
    fixHint: 'nothing to fix: set the same offset on the Smart 3D side when the file is attached',
    check: withRoute(({ facts, run }) => [
      {
        paths: ['IFCSITE'],
        message:
          facts.mapConversions === 0
            ? `IfcMapConversion is not written; the plant offset ${run.offsetMm.map((value) => value / 1000).join(', ')} m (rotation ${run.rotationDeg} deg) is in the IfcSite placement`
            : 'the file carries an IfcMapConversion, which Smart Interop Publisher may ignore',
      },
    ]),
  }),
  rule({
    n: 13,
    code: 'S3D_REF_SPATIAL_NAMES',
    layer: 'L3',
    severity: 'info',
    grade: 'C',
    fixHint: 'nothing to fix: the site and building take the Plant and Area names of the first hierarchy table row',
    check: withRoute(({ run }) =>
      run.renames.length === 0
        ? []
        : [
            {
              paths: run.renames.map((rename) => rename.entity),
              message: run.renames.map((rename) => `${rename.entity} "${rename.from}" written as "${rename.to}"`).join('; '),
            },
          ],
    ),
  }),
];
