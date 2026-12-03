/**
 * Reference-IFC view (plant 11 S3D, TECHNICAL_SPEC §3.3 `ifcView`, §5.12): the facts the S3D-REF rules read. An export (L4) takes them from the written
 * STEP text re-read by the independent reader `@lib/stepRead` (`ifcFacts`); `check_s3d_export`, which writes no file, takes them from the writer's own
 * record list (`ifcFactsOf(stepFileOfRecords(...))`, ifcRoute.ts): same entities, but no tokenizer, header or trailer check, so only an export proves the text.
 * @invariant pure and linear in the entities; a malformed record never throws, it is left out of the facts
 */

import { appendAll } from '@lib/appendAll';
import { stepString, readStep, type StepEntity, type StepFile, type StepValue } from '@lib/stepRead';
import { IFC4_ENTITIES, IFC4_ROOTED } from '../../../../building/exchange/ifcS3d';

export interface IfcProductFact {
  readonly id: number;
  readonly type: string;
  readonly guid: string;
  readonly name: string;
  readonly hasBody: boolean;
  /** Facets of the tessellated items of the body (swept solids count none). */
  readonly facets: number;
  /** A tessellated body whose edges are not each shared by two facets. */
  readonly open: boolean;
  readonly zeroAreaFacets: number;
  /** Every body item has an IfcStyledItem. */
  readonly styled: boolean;
  /** A part it aggregates (IfcRelAggregates, at any depth) has a body: an assembly such as an IfcStair of flights and a landing. */
  readonly partsHaveBody: boolean;
}

export interface IfcFacts {
  readonly schema: string;
  readonly errors: readonly string[];
  /** Entity name -> count, for the entities the IFC4 schema does not have. */
  readonly foreign: Readonly<Record<string, number>>;
  readonly lengthUnits: number;
  /** GlobalIds of the rooted entities, in file order. */
  readonly guids: readonly string[];
  /** Products with a placement (spatial elements and ports excluded): rooted IFC4 entities and foreign ones; resources are never read for it. */
  readonly products: readonly IfcProductFact[];
  readonly proxies: readonly IfcProductFact[];
  readonly mapConversions: number;
  /** `Pset_llull*` properties whose label holds several values joined with `; `. */
  readonly joinedProperties: readonly string[];
  readonly names: { readonly site: string; readonly building: string };
}

const NOT_PRODUCT = new Set([
  'IFCSITE',
  'IFCBUILDING',
  'IFCBUILDINGSTOREY',
  'IFCFACILITY',
  'IFCFACILITYPART',
  'IFCFACILITYPARTCOMMON',
  'IFCDISTRIBUTIONPORT',
]);

const refOf = (value: StepValue | undefined): number | null =>
  typeof value === 'string' && value.startsWith('#') && Number.isInteger(Number(value.slice(1))) ? Number(value.slice(1)) : null;

const refsOf = (value: StepValue | undefined): number[] =>
  Array.isArray(value) ? value.flatMap((item) => (refOf(item) === null ? [] : [refOf(item) as number])) : [];

/** The entity a `#n` reference names, undefined for anything else. */
const entityAt = (file: StepFile, ref: StepValue | undefined): StepEntity | undefined => {
  const id = refOf(ref);
  return id === null ? undefined : file.entities.get(id);
};

const coordinates = (file: StepFile, ref: StepValue | undefined): Array<readonly [number, number, number]> => {
  const list = entityAt(file, ref)?.args[0];
  return Array.isArray(list)
    ? list.map((point) => {
        const values = Array.isArray(point) ? point.map(Number) : [];
        return values.length >= 3
          ? ([values[0], values[1], values[2]] as unknown as readonly [number, number, number])
          : ([0, 0, 0] as const);
      })
    : [];
};

interface Tessellation {
  readonly facets: number;
  readonly open: boolean;
  readonly zeroArea: number;
}

/** Facets, open edges and zero-area facets of a face set; undefined for any other item. */
function tessellation(file: StepFile, item: StepEntity): Tessellation | undefined {
  let polygons: number[][];
  if (item.type === 'IFCTRIANGULATEDFACESET') {
    const index = item.args[3];
    polygons = Array.isArray(index) ? index.map((triple) => (Array.isArray(triple) ? triple.map(Number) : [])) : [];
  } else if (item.type === 'IFCPOLYGONALFACESET') {
    polygons = refsOf(item.args[2]).map((face) => {
      const loop = file.entities.get(face)?.args[0];
      return Array.isArray(loop) ? loop.map(Number) : [];
    });
  } else return undefined;
  const points = coordinates(file, item.args[0]);
  const edges = new Map<string, number>();
  let zeroArea = 0;
  for (const polygon of polygons) {
    let nx = 0;
    let ny = 0;
    let nz = 0;
    polygon.forEach((vertex, at) => {
      const next = polygon[(at + 1) % polygon.length] as number;
      const key = vertex < next ? `${vertex}-${next}` : `${next}-${vertex}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
      const a = points[vertex - 1];
      const b = points[next - 1];
      if (a === undefined || b === undefined) return;
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    });
    if (Math.hypot(nx, ny, nz) / 2 < 1e-12) zeroArea += 1;
  }
  return { facets: polygons.length, open: [...edges.values()].some((count) => count !== 2), zeroArea };
}

function productFact(file: StepFile, entity: StepEntity, styled: ReadonlySet<number>): IfcProductFact {
  const shape = entityAt(file, entity.args[6]);
  const hasBody = shape?.type === 'IFCPRODUCTDEFINITIONSHAPE';
  const items = hasBody
    ? refsOf(shape.args[2]).flatMap((id) => refsOf(file.entities.get(id)?.args[3]).flatMap((item) => file.entities.get(item) ?? []))
    : [];
  let facets = 0;
  let zeroAreaFacets = 0;
  let open = false;
  for (const item of items) {
    const found = tessellation(file, item);
    if (found === undefined) continue;
    facets += found.facets;
    zeroAreaFacets += found.zeroArea;
    open = open || found.open;
  }
  return {
    id: entity.id,
    type: entity.type,
    guid: stepString(entity.args[0]),
    name: stepString(entity.args[2]).trim(),
    hasBody,
    facets,
    open,
    zeroAreaFacets,
    styled: hasBody && items.length > 0 && items.every((item) => styled.has(item.id)),
    partsHaveBody: false,
  };
}

/** Marks the products whose aggregated parts (IfcRelAggregates, any depth) carry a body: one upward pass from the bodies over part -> whole edges (linear, cycle-safe, no recursion). */
function withAggregateBodies(products: IfcProductFact[], parts: ReadonlyMap<number, readonly number[]>): IfcProductFact[] {
  const wholesOf = new Map<number, number[]>();
  for (const [whole, related] of parts)
    for (const part of related) {
      const wholes = wholesOf.get(part);
      if (wholes === undefined) wholesOf.set(part, [whole]);
      else wholes.push(whole);
    }
  const reached = new Set<number>();
  const queue = products.filter((product) => product.hasBody).map((product) => product.id);
  for (const id of queue)
    for (const whole of wholesOf.get(id) ?? [])
      if (!reached.has(whole)) {
        reached.add(whole);
        queue.push(whole);
      }
  return products.map((product) => (reached.has(product.id) ? { ...product, partsHaveBody: true } : product));
}

function joinedProperties(file: StepFile, propertySets: readonly StepEntity[]): string[] {
  const names: string[] = [];
  for (const set of propertySets) {
    if (!stepString(set.args[2]).startsWith('Pset_llull')) continue;
    for (const id of refsOf(set.args[4])) {
      const property = file.entities.get(id);
      const value = property?.args[2];
      if (property?.type === 'IFCPROPERTYSINGLEVALUE' && Array.isArray(value) && stepString(value[1]).includes('; '))
        names.push(`${stepString(set.args[2])}.${stepString(property.args[0])}`);
    }
  }
  return names;
}

function lengthUnits(file: StepFile, assignment: StepEntity | undefined): number {
  return refsOf(assignment?.args[0]).filter((id) => {
    const unit = file.entities.get(id);
    return unit !== undefined && /^IFC(SI|CONVERSIONBASED)UNIT$/.test(unit.type) && unit.args[1] === '.LENGTHUNIT.';
  }).length;
}

/** The entities the facts read, gathered in one pass in file order (resources are only touched through references). */
interface Gathered {
  readonly styled: Set<number>;
  readonly foreign: Record<string, number>;
  readonly candidates: StepEntity[];
  readonly guids: string[];
  readonly propertySets: StepEntity[];
  readonly firsts: Map<string, StepEntity>;
  /** IfcRelAggregates: relating object id -> its part ids. */
  readonly parts: Map<number, number[]>;
  mapConversions: number;
}

const FIRST_OF = new Set(['IFCSITE', 'IFCBUILDING', 'IFCUNITASSIGNMENT']);

function addParts(parts: Map<number, number[]>, whole: number | null, related: readonly number[]): void {
  if (whole === null) return;
  const known = parts.get(whole);
  if (known === undefined) parts.set(whole, [...related]);
  else appendAll(known, related);
}

function gather(file: StepFile): Gathered {
  const gathered: Gathered = {
    styled: new Set(),
    foreign: {},
    candidates: [],
    guids: [],
    propertySets: [],
    firsts: new Map(),
    parts: new Map(),
    mapConversions: 0,
  };
  for (const entity of file.entities.values()) {
    const type = entity.type;
    const known = IFC4_ENTITIES.has(type);
    const rooted = IFC4_ROOTED.has(type);
    if (!known) gathered.foreign[type] = (gathered.foreign[type] ?? 0) + 1;
    if (rooted) gathered.guids.push(stepString(entity.args[0]));
    if ((rooted || !known) && !NOT_PRODUCT.has(type)) gathered.candidates.push(entity);
    if (type === 'IFCSTYLEDITEM') for (const ref of refsOf(entity.args[0])) gathered.styled.add(ref);
    else if (type === 'IFCPROPERTYSET') gathered.propertySets.push(entity);
    else if (type === 'IFCMAPCONVERSION') gathered.mapConversions += 1;
    else if (type === 'IFCRELAGGREGATES') addParts(gathered.parts, refOf(entity.args[4]), refsOf(entity.args[5]));
    else if (FIRST_OF.has(type) && !gathered.firsts.has(type)) gathered.firsts.set(type, entity);
  }
  return gathered;
}

/** The facts of one IFC text. */
export const ifcFacts = (text: string): IfcFacts => ifcFactsOf(readStep(text));

/** The facts of an IFC file already read. */
export function ifcFactsOf(file: StepFile): IfcFacts {
  const gathered = gather(file);
  const products = withAggregateBodies(
    gathered.candidates
      .filter((entity) => entityAt(file, entity.args[5])?.type === 'IFCLOCALPLACEMENT')
      .map((entity) => productFact(file, entity, gathered.styled)),
    gathered.parts,
  );
  const nameOf = (type: string): string => stepString(gathered.firsts.get(type)?.args[2]);
  return {
    schema: file.schema,
    errors: file.errors,
    foreign: gathered.foreign,
    lengthUnits: lengthUnits(file, gathered.firsts.get('IFCUNITASSIGNMENT')),
    guids: gathered.guids,
    products,
    proxies: products.filter((product) => product.type === 'IFCBUILDINGELEMENTPROXY'),
    mapConversions: gathered.mapConversions,
    joinedProperties: joinedProperties(file, gathered.propertySets),
    names: { site: nameOf('IFCSITE'), building: nameOf('IFCBUILDING') },
  };
}
