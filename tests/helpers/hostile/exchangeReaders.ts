/** Hostile-input table: exchange text formats (STEP Part 21, IGES, DXF, survey text / DXF, `.lld` designs). */
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { parseDxf } from '@lib/dxfRead';
import { summarizeIges } from '@lib/iges/summary';
import { parseRecords } from '@lib/step21/records';
import { summarizeStep21 } from '@lib/step21/summary';
import { flattenTree } from '@core/commands/exchange/stepFlatten';
import type { ImportedExchange } from '@core/geometry/kernelExchange';
import { DesignError } from '@design/errors';
import { parseDesign } from '@design/parse';
import { buildValueExpr } from '@design/valueExpr';
import { evaluateValue } from '@design/valueEval';
import { coerceValue } from '@design/valueSchema';
import { loadModules } from '@design/modules';
import { runDesign } from '@design/run';
import { parseSurvey } from '@aec/civil/survey/surveyParse';
import { fakeIgesText } from '../fakeXdeKernel';
import { asText, repeated, type HostileReader } from './types';

const stepRecord = (k: number): string =>
  `#${3 * k + 1}=CARTESIAN_POINT('p${k}',(${k}.5,0.,1.E-3));\n#${3 * k + 2}=PRODUCT('id${k}','name ''${k}''','',(#${3 * k + 3}));\n#${3 * k + 3}=PROPERTY_DEFINITION('geometric validation property','',#${3 * k + 1});\n`;
const stepBuild = (records: number): string =>
  repeated(
    "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('x'),'2;1');\nFILE_NAME('a','2026',(''),(''),'','','');\nFILE_SCHEMA(('AP242'));\nENDSEC;\nDATA;\n",
    stepRecord,
    'ENDSEC;\nEND-ISO-10303-21;\n',
    records,
  );
const stepNest = (depth: number): string => `DATA;\n#1=A(${'('.repeat(depth)}${')'.repeat(depth)});\n`;
const stepExtras = [
  { name: 'many unterminated strings', input: () => "#1=A('".repeat(200_000) },
  { name: 'many unterminated comments', input: () => 'DATA;\n' + '#1=A(/*'.repeat(200_000) },
  { name: 'many DATA; keywords', input: () => 'DATA ;\n'.repeat(300_000) },
  { name: 'many record openers without bodies', input: () => '#'.repeat(1_000_000) },
  { name: 'huge record ids', input: () => 'DATA;\n' + '#99999999999999999999999=A();\n'.repeat(50_000) },
  { name: 'many unterminated records', input: () => 'DATA;\n' + '#1=A('.repeat(300_000) },
];

const igesBuild = (records: number): string =>
  fakeIgesText(Array.from({ length: records }, (_, k) => [186, 514, 510, 110, 406][k % 5] as number));

const dxfPoint = (k: number): string => `0\nPOINT\n8\nL${k % 7}\n10\n${k}.5\n20\n${k}\n30\n${k + 1}.25\n`;
const dxfBuild = (records: number): string =>
  repeated('0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n', dxfPoint, '0\nENDSEC\n0\nEOF\n', records);
const dxfLines = (records: number): string =>
  repeated(
    '0\nSECTION\n2\nENTITIES\n',
    (k) => `0\nLINE\n8\n0\n10\n${k}\n20\n0\n11\n${k}\n21\n5\n0\nLWPOLYLINE\n8\n0\n90\n2\n10\n0\n20\n${k}\n10\n3\n20\n4\n`,
    '0\nENDSEC\n0\nEOF\n',
    records,
  );
/** DXF text from flat `code, value, code, value…` arguments. */
const groups = (...flat: Array<string | number>): string => flat.join('\n') + '\n';
const inEntities = (...flat: Array<string | number>): string => groups(0, 'SECTION', 2, 'ENTITIES', ...flat, 0, 'ENDSEC', 0, 'EOF');
/** A HATCH (square), a SPLINE (fit points) and a full ELLIPSE per record: the readers of dxfReadShapes. */
// prettier-ignore
const dxfShapes = (records: number): string =>
  repeated(
    groups(0, 'SECTION', 2, 'ENTITIES'),
    (k) =>
      groups(0, 'HATCH', 8, 'H', 10, 0, 20, 0, 30, 0, 70, 1, 91, 1, 92, 3, 72, 0, 73, 1, 93, 4, 10, k, 20, 0, 10, k + 1, 20, 0, 10, k + 1, 20, 1, 10, k, 20, 1, 97, 0, 75, 0, 76, 1, 98, 0) +
      groups(0, 'SPLINE', 8, 'S', 70, 0, 11, k, 21, 0, 11, k, 21, 3, 11, k + 2, 21, 3) +
      groups(0, 'ELLIPSE', 8, 'E', 10, k, 20, 0, 11, 2, 21, 0, 40, 0.5, 41, 0, 42, 6.283185307179586),
    groups(0, 'ENDSEC', 0, 'EOF'),
    records,
  );
const dxfShapeExtras = [
  { name: 'HATCH with astronomical path / vertex counts', input: () => inEntities(0, 'HATCH', 91, 99999999999, 92, 2, 93, 99999999999) },
  {
    name: 'HATCH with thousands of empty paths',
    input: () =>
      groups(0, 'SECTION', 2, 'ENTITIES', 0, 'HATCH', 91, 4999) + groups(92, 3, 72, 0, 93, 2).repeat(4999) + groups(0, 'ENDSEC', 0, 'EOF'),
  },
  {
    name: 'HATCH named ANSI32 pattern with pattern angle 52 and scale 41 not 0 / 1',
    input: () =>
      inEntities(
        0,
        'HATCH',
        8,
        'H',
        10,
        0,
        20,
        0,
        30,
        0,
        2,
        'ANSI32',
        70,
        0,
        71,
        0,
        91,
        1,
        92,
        3,
        72,
        0,
        73,
        1,
        93,
        3,
        10,
        0,
        20,
        0,
        10,
        9,
        20,
        0,
        10,
        0,
        20,
        9,
        97,
        0,
        75,
        0,
        76,
        1,
        52,
        30,
        41,
        2,
        77,
        0,
        78,
        1,
        53,
        75,
        43,
        0,
        44,
        0,
        45,
        -18.4,
        46,
        4.9,
        79,
        0,
        98,
        0,
      ),
  },
  {
    name: 'HATCH spline edge with astronomical knot / control counts',
    input: () => inEntities(0, 'HATCH', 91, 1, 92, 1, 93, 1, 72, 4, 94, 3, 73, 1, 74, 0, 95, 99999999999, 96, 99999999999),
  },
  {
    name: 'HATCH spline edge with 99 990 control points and a huge fit-point count',
    input: () =>
      groups(0, 'SECTION', 2, 'ENTITIES', 0, 'HATCH', 91, 1, 92, 1, 93, 1, 72, 4, 94, 3, 73, 0, 74, 0, 95, 99994, 96, 99990) +
      '40\n0\n'.repeat(99994) +
      '10\n0\n20\n1\n'.repeat(99990) +
      groups(97, 99999999, 0, 'ENDSEC', 0, 'EOF'),
  },
  {
    name: 'HATCH with 4999 ellipse edges (zero, negative and NaN ratios, a zero major axis)',
    input: () =>
      groups(0, 'SECTION', 2, 'ENTITIES', 0, 'HATCH', 91, 4999) +
      [
        groups(92, 1, 93, 1, 72, 3, 10, 0, 20, 0, 11, 0, 21, 0, 40, 0.5, 50, 0, 51, 360, 73, 1),
        groups(92, 1, 93, 1, 72, 3, 10, 0, 20, 0, 11, 2, 21, 0, 40, 'NaN', 50, 0, 51, 90, 73, 1),
        groups(92, 1, 93, 1, 72, 3, 10, 0, 20, 0, 11, 2, 21, 0, 40, -1, 50, 0, 51, 90, 73, 0),
      ]
        .join('')
        .repeat(1666) +
      groups(92, 1, 93, 1, 72, 3, 10, 0, 20, 0, 11, 2, 21, 0, 40, 0.5, 50, 0, 51, 1e308, 73, 1) +
      groups(0, 'ENDSEC', 0, 'EOF'),
  },
  { name: 'SPLINE with absurd degree and knot counts', input: () => inEntities(0, 'SPLINE', 71, 99999999, 72, 99999999, 73, 3) },
  {
    name: 'SPLINE with 200k control points',
    input: () => groups(0, 'SECTION', 2, 'ENTITIES', 0, 'SPLINE', 71, 3) + '10\n0\n20\n0\n'.repeat(200_000) + groups(0, 'ENDSEC', 0, 'EOF'),
  },
  {
    name: 'SPLINE with NaN knots',
    input: () => inEntities(0, 'SPLINE', 71, 1, 40, 'NaN', 40, 0, 40, 1, 40, 1, 10, 0, 20, 0, 10, 1, 20, 1),
  },
  {
    name: 'SPLINE with a zero weight, decreasing knots and +-1e308 knots',
    input: () =>
      inEntities(
        ...[0, 'SPLINE', 71, 1, 40, 0, 40, 0, 40, 1, 40, 1, 10, 0, 20, 0, 10, 1, 20, 1, 41, 1, 41, 0],
        ...[0, 'SPLINE', 71, 1, 40, 1, 40, 0, 40, 1, 40, 1, 10, 0, 20, 0, 10, 1, 20, 1],
        ...[0, 'SPLINE', 71, 1, 40, -1e308, 40, -1e308, 40, 1e308, 40, 1e308, 10, 0, 20, 0, 10, 1, 20, 1],
      ),
  },
  {
    name: 'a self-referencing block of 50 empty INSERTs',
    input: () =>
      groups(
        0,
        'SECTION',
        2,
        'BLOCKS',
        0,
        'BLOCK',
        2,
        'B',
        10,
        0,
        20,
        0,
        30,
        0,
        ...Array.from({ length: 50 }, () => [0, 'INSERT', 2, 'B', 8, '0']).flat(),
      ) + groups(0, 'ENDBLK', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES', 0, 'INSERT', 2, 'B', 8, '0', 0, 'ENDSEC', 0, 'EOF'),
  },
  {
    name: 'ELLIPSE with zero / negative / NaN ratio',
    input: () => inEntities(0, 'ELLIPSE', 11, 1, 40, 0, 0, 'ELLIPSE', 11, 1, 40, -3, 0, 'ELLIPSE', 11, 'NaN', 40, 'NaN'),
  },
];
/** One DIMENSION of each kind per record (linear, aligned, radius, diameter, 2-line and 3-point angular) and a DIMSTYLE: the readers of dxfDimensionRead. */
// prettier-ignore
const dxfDimensions = (records: number): string =>
  repeated(
    groups(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'DIMSTYLE', 0, 'DIMSTYLE', 2, 'Standard', 40, 2, 140, 2.5, 41, 2.5, 142, 0, 271, 2, 179, 1, 278, 44, 3, 'R<> mm', 0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES'),
    (k) => {
      const head = (type: number): Array<string | number> => [0, 'DIMENSION', 8, 'D', 2, `*D${k}`, 3, 'Standard', 70, type + 32, 10, k + 4, 20, k + 2, 11, k, 21, k, 1, k % 3 === 0 ? '<> TYP' : ''];
      const by = k % 6;
      if (by === 0) return groups(...head(0), 13, k, 23, 0, 14, k + 9, 24, 1, 50, 0);
      if (by === 1) return groups(...head(1), 13, k, 23, 0, 14, k + 9, 24, 5);
      if (by === 2) return groups(...head(4), 15, k + 3, 25, 5);
      if (by === 3) return groups(...head(3), 15, k + 3, 25, 5);
      if (by === 4) return groups(...head(2), 13, 0, 23, 0, 14, k + 5, 24, 0, 15, 0, 25, 0, 16, 2, 26, 2);
      return groups(...head(5), 13, k + 5, 23, 0, 14, 0, 24, k + 5, 15, 0, 25, 0);
    },
    groups(0, 'ENDSEC', 0, 'EOF'),
    records,
  );
/** DIMENSION entities that are malformed in the ways a hostile file would be: missing / non-numeric codes, a block that names itself, a huge text. */
const dxfDimensionExtras = [
  { name: 'DIMENSION with every code missing', input: () => inEntities(...Array.from({ length: 2000 }, () => [0, 'DIMENSION']).flat()) },
  {
    name: 'DIMENSION with NaN / infinite / non-numeric coordinates',
    input: () =>
      inEntities(
        0,
        'DIMENSION',
        70,
        0,
        13,
        'NaN',
        14,
        'Infinity',
        10,
        'abc',
        50,
        'NaN',
        0,
        'DIMENSION',
        70,
        4,
        10,
        '1e999',
        15,
        '-1e999',
        0,
        'DIMENSION',
        70,
        'x',
        3,
      ),
  },
  {
    name: 'DIMENSION with a megabyte of text',
    input: () => inEntities(0, 'DIMENSION', 70, 32, 13, 0, 14, 5, 10, 0, 20, 3, 50, 0, 1, 'x'.repeat(1_000_000)),
  },
  {
    name: 'dimension blocks that contain dimensions naming themselves',
    input: () =>
      groups(0, 'SECTION', 2, 'BLOCKS') +
      groups(0, 'BLOCK', 2, '*D1', 70, 1, 10, 0, 20, 0, 30, 0) +
      Array.from({ length: 50 }, () => groups(0, 'DIMENSION', 2, '*D1', 70, 6)).join('') +
      groups(0, 'ENDBLK', 0, 'ENDSEC') +
      groups(0, 'SECTION', 2, 'ENTITIES') +
      groups(0, 'DIMENSION', 2, '*D1', 70, 6) +
      groups(0, 'ENDSEC', 0, 'EOF'),
  },
  {
    name: 'DIMSTYLE records with hostile numbers',
    input: () =>
      groups(
        0,
        'SECTION',
        2,
        'TABLES',
        0,
        'DIMSTYLE',
        2,
        'A',
        40,
        'NaN',
        140,
        -5,
        41,
        '1e999',
        271,
        99999999999,
        278,
        'x',
        3,
        '<>'.repeat(100000),
        0,
        'ENDSEC',
      ) + inEntities(0, 'POINT'),
  },
];
const dxfExtras = [
  { name: 'odd number of lines (code without value)', input: () => dxfBuild(50) + '0' },
  { name: 'codes that are not integers', input: () => 'abc\nvalue\n'.repeat(200_000) },
  { name: 'many SECTION openers', input: () => '0\nSECTION\n2\nENTITIES\n'.repeat(100_000) },
  {
    name: 'huge vertex counts',
    input: () => dxfBuild(3).replace('0\nENDSEC\n0\nEOF', '0\nLWPOLYLINE\n90\n99999999999\n0\nENDSEC\n0\nEOF'),
  },
];

const surveyBuild = (records: number): string =>
  repeated('P,E,N,Z,D\n', (k) => `${k},${k}.5,${k * 2},${k % 9}.25,code ${k}\n`, '', records);

const lldBuild = (records: number): string =>
  repeated(
    'design part units=mm\nparam w = 80mm\n',
    (k) => `add_box b${k} size=[w, 10, ${k}] color="#c8553d" # note\n`,
    'check volume of=b0 expect ~= 1600 ± 2%\n',
    records,
  );

/** `DesignError` is the documented syntax refusal of the `.lld` parser; anything else thrown is a defect. */
const readDesign = (text: string): unknown => {
  try {
    return parseDesign(text);
  } catch (error) {
    if (error instanceof DesignError) return { refusal: error.message };
    throw error;
  }
};

/** The `.lld` value pipeline of apply_design / check_design / expand_design (text -> tree -> value -> JSON), without a kernel. */
const readValue = (text: string): unknown => {
  try {
    const expr = buildValueExpr(text, { units: 'mm', paramKey: null, line: 1 });
    const host = { line: 1, vars: {}, parameters: { w: 2 }, functions: new Map(), alias: () => undefined };
    return { value: coerceValue(evaluateValue(expr, host), {}, 'value', 1) };
  } catch (error) {
    if (error instanceof DesignError) return { refusal: error.message };
    throw error;
  }
};

const doubling = (levels: number): string =>
  `let a0 = "xxxxxxxxxx" in ${Array.from({ length: levels }, (_, k) => `let a${k + 1} = a${k} + a${k} in `).join('')}len(a${levels})`;

/** `{ source, files }` JSON through parse, module loading and a kernel-free run (add_box lines): a DesignError is the documented refusal. */
const readModules = (text: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) return { refusal: 'not an object' };
    const { source, files } = parsed as { source?: unknown; files?: unknown };
    if (typeof source !== 'string' || typeof files !== 'object' || files === null) return { refusal: 'no source / files' };
    const statements = parseDesign(source);
    return runDesign(createEmptyDocument(), statements, undefined, undefined, loadModules(statements, files as Record<string, string>));
  } catch (error) {
    if (error instanceof DesignError || error instanceof SyntaxError) return { refusal: error.message };
    throw error;
  }
};

const BOX = 'module m() {\n  add_box b size=[1, 1, 1]\n  export b\n}\n';
const moduleCase = (source: string, files: Record<string, string>): string => JSON.stringify({ source, files });
const wide = (count: number): string =>
  moduleCase(
    Array.from({ length: count }, (_, k) => `use "w${k}.lld" as w${k}`).join('\n'),
    Object.fromEntries(Array.from({ length: count }, (_, k) => [`w${k}.lld`, BOX])),
  );

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const product = (name: string, assembly: boolean, solids: number[]): object => ({ name, assembly, layers: [], solids });
const solidRecord = {
  brep: 'b',
  name: 'part',
  validAsRead: true,
  validAfterHeal: true,
  actions: [],
  maxToleranceMm: 0,
  freeEdges: 0,
  faces: 6,
  faceted: false,
};
const census = { roots: 1, solids: 1, shells: 1, openShells: 0, faces: 6 };

/** The kernel's answer is typed JSON from the sidecar: a garbage text never reaches flattenTree, so the harness drops it here. */
function treeOf(text: string): ImportedExchange | null {
  try {
    const value = JSON.parse(text) as Partial<Record<keyof ImportedExchange, unknown>> | null;
    return value !== null &&
      Array.isArray(value.products) &&
      Array.isArray(value.occurrences) &&
      Array.isArray(value.roots) &&
      Array.isArray(value.solids)
      ? (value as ImportedExchange)
      : null;
  } catch {
    return null;
  }
}

/** A tree of `depth` nested assemblies whose innermost one places one part `uses` times. */
function productTree(uses: number, depth: number): string {
  const assemblies = Array.from({ length: depth }, (_, k) => product(`A${k}`, true, []));
  const chain = Array.from({ length: depth - 1 }, (_, k) => ({ parent: k, product: k + 1, name: `a${k}`, matrix: IDENTITY }));
  const uses_ = Array.from({ length: uses }, (_, k) => ({ parent: depth - 1, product: depth, name: `u${k}`, matrix: IDENTITY }));
  return JSON.stringify({
    solids: [solidRecord],
    census,
    skipped: [],
    products: [...assemblies, product('Part', false, [0])],
    occurrences: [...chain, ...uses_],
    roots: [0],
  });
}

/** `levels` assemblies each using the next twice, ending in an empty part: 2^levels paths that place nothing. */
function diamondTree(levels: number): string {
  return JSON.stringify({
    solids: [solidRecord],
    census,
    skipped: [],
    products: Array.from({ length: levels + 1 }, (_, k) => product(`D${k}`, k < levels, [])),
    occurrences: Array.from({ length: levels }, (_, k) => [
      { parent: k, product: k + 1, name: 'a', matrix: IDENTITY },
      { parent: k, product: k + 1, name: 'b', matrix: IDENTITY },
    ]).flat(),
    roots: [0],
  });
}

const created = (result: unknown): boolean => (result as { affected: string[] }).affected.length > 0;

export const EXCHANGE_READERS: readonly HostileReader[] = [
  {
    name: 'step: parseRecords (Part 21 reader)',
    covers: ['core/src/lib/step21/records.ts:parseRecords'],
    input: 'text',
    build: stepBuild,
    nest: stepNest,
    extra: stepExtras,
    read: (input) => parseRecords(asText(input)),
    accepts: (result) => (result as { bodies: Map<number, string> }).bodies.size === 9,
  },
  {
    name: 'step: summarizeStep21',
    covers: ['core/src/lib/step21/summary.ts:summarizeStep21', 'import_step_exact'],
    input: 'text',
    build: stepBuild,
    nest: stepNest,
    extra: stepExtras,
    read: (input) => summarizeStep21(asText(input)),
    accepts: (result) => (result as { products: string[] }).products.length === 3,
  },
  {
    // the kernel parses the Part 21 text natively; what TypeScript walks is the product tree it answers (tessellate_step), as JSON here
    name: 'step: flattenTree (the product tree tessellate_step places)',
    covers: ['tessellate_step'],
    input: 'text',
    build: (records) => productTree(records, 1),
    nest: (depth) => productTree(1, depth),
    extra: [
      { name: 'doubling diamond of empty assemblies', input: () => diamondTree(40) },
      {
        name: 'cyclic tree',
        input: () =>
          JSON.stringify({ ...JSON.parse(productTree(2, 2)), occurrences: [{ parent: 0, product: 0, name: 'self', matrix: IDENTITY }] }),
      },
    ],
    read: (input) => {
      const tree = treeOf(asText(input));
      return tree === null ? 'not a tree' : flattenTree(tree, 10_000);
    },
    accepts: (result) => Array.isArray(result) && result.length === 3,
  },
  {
    name: 'iges: summarizeIges',
    covers: ['core/src/lib/iges/summary.ts:summarizeIges', 'import_iges'],
    input: 'text',
    build: igesBuild,
    extra: [
      { name: 'many Hollerith headers', input: () => '999999999H'.repeat(200_000).padEnd(72) + 'G      1\n' },
      { name: 'long global section', input: () => `${'1,'.repeat(36).padEnd(72)}G${'1'.padStart(7)}\n`.repeat(20_000) },
    ],
    read: (input) => summarizeIges(asText(input)),
    accepts: (result) => (result as { entities: number }).entities === 3,
  },
  {
    name: 'dxf: parseDxf (points, header)',
    covers: ['core/src/lib/dxfRead.ts:parseDxf'],
    input: 'text',
    build: dxfBuild,
    extra: dxfExtras,
    read: (input) => parseDxf(asText(input)),
    accepts: (result) => result !== null,
  },
  {
    name: 'dxf: parseDxf (lines, lwpolylines)',
    covers: [],
    input: 'text',
    build: dxfLines,
    extra: dxfExtras,
    read: (input) => parseDxf(asText(input)),
    accepts: (result) => result !== null,
  },
  {
    name: 'dxf: import_dxf (HATCH, SPLINE, ELLIPSE)',
    covers: ['core/src/lib/dxfReadShapes.ts:readHatch', 'core/src/lib/dxfReadShapes.ts:readSpline'],
    input: 'text',
    build: dxfShapes,
    extra: [...dxfExtras, ...dxfShapeExtras],
    read: (input) => execute(createEmptyDocument(), 'import_dxf', { text: asText(input) }),
    accepts: created,
  },
  {
    name: 'dxf: import_dxf (DIMENSION, DIMSTYLE)',
    covers: ['core/src/lib/dxfDimensionRead.ts:readDimension', 'core/src/lib/dxfDimensionRead.ts:readDimStyle'],
    input: 'text',
    build: dxfDimensions,
    extra: [...dxfExtras, ...dxfDimensionExtras],
    read: (input) => execute(createEmptyDocument(), 'import_dxf', { text: asText(input) }),
    accepts: created,
  },
  {
    name: 'dxf: import_dxf (execute)',
    covers: ['import_dxf'],
    input: 'text',
    build: dxfLines,
    extra: dxfExtras,
    read: (input) => execute(createEmptyDocument(), 'import_dxf', { text: asText(input) }),
    accepts: created,
  },
  {
    name: 'dxf: import_survey_dxf (execute)',
    covers: ['import_survey_dxf'],
    input: 'text',
    build: dxfBuild,
    extra: dxfExtras,
    read: (input) => execute(createEmptyDocument(), 'import_survey_dxf', { text: asText(input) }),
    accepts: created,
  },
  {
    name: 'survey: parseSurvey (PENZD text)',
    covers: ['domain-aec/src/civil/survey/surveyParse.ts:parseSurvey'],
    input: 'text',
    build: surveyBuild,
    read: (input) => parseSurvey(asText(input), 'PENZD'),
    accepts: (result) => (result as { points: unknown[] }).points.length === 3,
  },
  {
    name: 'survey: import_survey_points (execute)',
    covers: ['import_survey_points'],
    input: 'text',
    build: surveyBuild,
    read: (input) => execute(createEmptyDocument(), 'import_survey_points', { text: asText(input), format: 'PENZD' }),
    accepts: created,
  },
  {
    name: 'design: parseDesign (.lld)',
    covers: ['design-lang/src/parse.ts:parseDesign', 'design-lang/src/parse.ts:parseValue'],
    input: 'text',
    build: lldBuild,
    nest: (depth) => `add_box b size=${'['.repeat(depth)}1${']'.repeat(depth)}\n`,
    extra: [
      { name: 'deeply nested for blocks', input: () => 'for i in 0..2 {\n'.repeat(20_000) },
      { name: 'many unclosed brackets', input: () => 'add_box b size=' + '['.repeat(100_000) },
      { name: 'many unterminated strings', input: () => 'add_box b name="'.repeat(50_000) },
    ],
    read: (input) => readDesign(asText(input)),
    accepts: (result) => Array.isArray(result),
  },
  {
    name: 'design: value language (apply_design, check_design, expand_design)',
    covers: [
      'design-lang/src/valueExpr.ts:buildValueExpr',
      'design-lang/src/valueEval.ts:evaluateValue',
      'design-lang/src/valueSchema.ts:coerceValue',
      'apply_design',
      'check_design',
      'expand_design',
    ],
    input: 'text',
    build: (records) => `[for i in 0..<${records}: {k: i * w, s: "a" + "b"}]`,
    nest: (depth) => `${'['.repeat(depth)}1${']'.repeat(depth)}`,
    maxRecords: 1 << 12,
    extra: [
      { name: 'range-bodied comprehension', input: () => 'len([for i in 0..<3000: 0..<100000])' },
      { name: 'zip bomb', input: () => '[for i in 0..<100000: zip(0..<100000, 0..<100000)][0][0]' },
      { name: 'sum of a big list in a loop', input: () => 'let a = 0..<100000 in len([for i in 0..<20000: sum(a)])' },
      { name: 'shared list repeated by coerce', input: () => 'let a = 0..<100000 in [for i in 0..<1000: a]' },
      { name: 'string doubling', input: () => doubling(30) },
      { name: 'flat operator chain', input: () => `1${'+1'.repeat(50_000)}` },
      { name: 'flat index chain', input: () => `[[0]]${'[0]'.repeat(20_000)}` },
      { name: 'reserved object key', input: () => '{__proto__: 1}' },
      { name: 'duplicate object key', input: () => '{a: 1, a: 2}' },
      { name: 'unknown names and calls', input: () => 'zzz(1, qqq.rrr[3])' },
    ],
    read: (input) => readValue(asText(input)),
    accepts: (result) => Array.isArray((result as { value?: unknown }).value),
  },
  {
    name: 'design: run budget (nested loops, near-limit values; apply_design)',
    covers: [],
    input: 'text',
    build: (records) => `for i in 0..${Math.min(records, 60) - 1} {\n  add_box b{i} size=[1, 1, 1]\n}\n`,
    maxRecords: 60,
    extra: [
      {
        name: 'nested empty loops',
        input: () => 'for a in 0..999 {\n for b in 0..999 {\n for c in 0..999 {\n for d in 0..999 {\n }\n }\n }\n}\n',
      },
      {
        name: 'many near-limit values',
        input: () => Array.from({ length: 40 }, (_, k) => `add_box b${k} size=[len([for i in 0..<9000: sum(0..<90)]), 1, 1]`).join('\n'),
      },
    ],
    read: (input) => {
      try {
        const statements = parseDesign(asText(input));
        return runDesign(createEmptyDocument(), statements);
      } catch (error) {
        if (error instanceof DesignError) return { refusal: error.message };
        throw error;
      }
    },
    accepts: (result) => typeof (result as { commands?: number }).commands === 'number',
  },
  {
    name: 'design: modules (loadModules, use ... as ..., apply_design)',
    covers: ['design-lang/src/modules.ts:loadModules', 'design-lang/src/run.ts:runDesign'],
    input: 'text',
    build: (records) => wide(Math.min(records, 60)),
    maxRecords: 1 << 8,
    extra: [
      {
        name: 'import cycle',
        input: () =>
          moduleCase('use "a.lld" as a', {
            'a.lld': 'module a() {\n  use "b.lld" as b\n}\n',
            'b.lld': 'module b() {\n  use "a.lld" as a\n}\n',
          }),
      },
      {
        name: 'depth 9 chain',
        input: () =>
          moduleCase(
            'use "m0.lld" as x',
            Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`m${k}.lld`, `module m${k}() {\n  use "m${k + 1}.lld" as x\n}\n`])),
          ),
      },
      { name: '65 files', input: () => wide(65) },
      { name: '300 KB module', input: () => moduleCase('use "big.lld" as b', { 'big.lld': `module big() {\n}\n${'#'.repeat(300_000)}` }) },
      {
        name: 'multibyte module over the byte limit',
        input: () => moduleCase('use "big.lld" as b', { 'big.lld': `module big() {\n}\n# ${'é'.repeat(140_000)}` }),
      },
      { name: 'NUL path', input: () => moduleCase('use "a\\u0000.lld" as a', {}) },
      { name: 'backslash path', input: () => moduleCase('use "a\\\\b.lld" as a', {}) },
      { name: 'drive-letter path', input: () => moduleCase('use "C:/x.lld" as a', {}) },
      {
        name: 'diamond ladder (2^20 instances)',
        input: () =>
          moduleCase(
            'use "d0.lld" as d',
            Object.fromEntries(
              Array.from({ length: 21 }, (_, k) => [
                `d${k}.lld`,
                k === 20 ? BOX : `module d${k}() {\n  use "d${k + 1}.lld" as l\n  use "d${k + 1}.lld" as r\n}\n`,
              ]),
            ),
          ),
      },
      { name: 'many unclosed modules', input: () => moduleCase('use "u.lld" as u', { 'u.lld': 'module u() {\n'.repeat(5000) }) },
      { name: 'not JSON', input: () => 'use' },
    ],
    read: (input) => readModules(asText(input)),
    accepts: (result) => typeof (result as { commands?: number }).commands === 'number',
  },
];
