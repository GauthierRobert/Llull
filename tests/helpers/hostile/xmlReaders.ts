/** Hostile-input table: XML-family readers (core xmlRead, QIF, OpenVSP). */
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { readXml } from '@lib/xmlRead';
import { parseXml as parseVspXml } from '@aero/surfacing/vspXml';
import { parseXml as parseQifXml } from '@plm/qif/xml';
import { readQifResults } from '@plm/qif/results';
import { readSvgScene } from '@core/commands/exchange/svgScene';
import { parsePathData } from '@core/commands/exchange/svgPath';
import { parseNumberList, parseTransform } from '@core/commands/exchange/svgMatrix';
import { parseColor } from '@core/commands/exchange/svgPaint';
import { asText, repeated, type HostileReader } from './types';

const nestXml = (depth: number): string => '<a>'.repeat(depth) + 'x' + '</a>'.repeat(depth);
const unterminated = (open: string): string => open.repeat(100_000);

const xmlRecord = (index: number): string => `<item id="${index}" v="1.5e3">t&amp;${index}<!-- c --><![CDATA[<raw>]]></item>\n`;
const xmlBuild = (records: number): string => repeated('<?xml version="1.0"?>\n<root xmlns:p="urn:p">\n', xmlRecord, '</root>\n', records);

const QIF3 = 'http://qifstandards.org/xsd/qif3';
const qifRow = (index: number): string =>
  `<DiameterCharacteristicMeasurement id="${index + 10}"><Status><CharacteristicStatusEnum>PASS</CharacteristicStatusEnum></Status><CharacteristicItemId>${index}</CharacteristicItemId><Value>1.${index}</Value></DiameterCharacteristicMeasurement>`;
const qifBuild = (records: number): string =>
  repeated(
    `<?xml version="1.0"?><QIFDocument xmlns="${QIF3}" versionQIF="3.0.0" idMax="9"><Results><MeasurementResultsSet n="1"><MeasurementResults id="5"><MeasuredCharacteristics><CharacteristicMeasurements n="${records}">`,
    qifRow,
    '</CharacteristicMeasurements></MeasuredCharacteristics></MeasurementResults></MeasurementResultsSet></Results></QIFDocument>',
    records,
  );

const vspBuild = (records: number): string =>
  repeated(
    `<?xml version="1.0"?><Vsp_Geometry><Version>3</Version><Vehicle><Geom><ParmContainer><Name>WingGeom</Name>
<Group Name="XSec_1"><Span Value="63.63"/><Root_Chord Value="16.672"/><Tip_Chord Value="7.5024"/><Sweep Value="45"/></Group>
`,
    (index) => `<Group Name="G${index}"><P${index} Value="${index}.5"/></Group>\n`,
    `</ParmContainer><XSecSurf><XSec><XSecCurve><Type>7</Type><Camber Value="0"/><CamberLoc Value="0"/><ThickChord Value="0.12"/></XSecCurve></XSec><XSec><XSecCurve><Type>7</Type><Camber Value="0"/><CamberLoc Value="0"/><ThickChord Value="0.12"/></XSecCurve></XSec></XSecSurf></Geom></Vehicle></Vsp_Geometry>`,
    records,
  );

const SVG_NS = 'xmlns="http://www.w3.org/2000/svg"';
const svgBuild = (records: number): string =>
  repeated(
    `<svg ${SVG_NS} width="100mm" height="100mm" viewBox="0 0 100 100"><g transform="translate(1 2)">`,
    (index) =>
      `<path d="M${index % 90} 0 l5 0 c1 1 2 2 3 3 a2 2 0 0 1 4 0 z" id="p${index}"/><circle cx="1" cy="1" r="${1 + (index % 5)}"/>\n`,
    '</g></svg>',
    records,
  );
const svgNest = (depth: number): string =>
  `<svg ${SVG_NS}>` + '<g transform="scale(1.01)">'.repeat(depth) + '<line x2="1"/>' + '</g>'.repeat(depth) + '</svg>';
const svgOverflow = `<svg ${SVG_NS}><g transform="scale(1e300)"><rect width="1e10" height="1"/><circle r="1e10"/><ellipse rx="1e10" ry="1"/><path d="M0 0 C 1e10 0 1e10 1e10 0 1e10 Z"/></g></svg>`;
const svgArcBomb = (): string =>
  `<svg ${SVG_NS}><path d="` +
  Array.from(
    { length: 2000 },
    (_, k) => `M ${k % 100} ${Math.floor(k / 100)}` + ' A 50 30 0 1 1 100 0 A 50 30 0 1 1 0 0'.repeat(31) + ' Z',
  ).join(' ') +
  '"/></svg>';

/** Runs import_svg and fails (throws) when any created entity carries a non-finite number. */
function importSvgFinite(text: string): unknown {
  const result = execute(createEmptyDocument(), 'import_svg', { text });
  const stack: unknown[] = result.affected.map((id) => result.document.entities[id]);
  while (stack.length > 0) {
    const value = stack.pop();
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('import_svg created a non-finite number');
    if (typeof value === 'object' && value !== null) stack.push(...Object.values(value));
  }
  return result;
}

const svgExtras = [
  { name: 'svg: overflowing transforms (finite entities only)', input: () => svgOverflow },
  { name: 'svg: 2000 subpaths of 62 elliptic arcs (bounded work)', input: svgArcBomb },
  { name: 'svg: huge path of unterminated numbers', input: () => `<svg ${SVG_NS}><path d="M` + '1e'.repeat(200_000) + '"/></svg>' },
  { name: 'svg: arc flags without separators', input: () => `<svg ${SVG_NS}><path d="M0 0` + 'a1 1 0 1150 0'.repeat(50_000) + '"/></svg>' },
  { name: 'svg: many NaN / hex numbers', input: () => `<svg ${SVG_NS}><polyline points="` + 'NaN,0x1 '.repeat(100_000) + '"/></svg>' },
  {
    name: 'svg: long transform list',
    input: () => `<svg ${SVG_NS}><g transform="` + 'translate(1) '.repeat(100_000) + '"><line x2="1"/></g></svg>',
  },
  { name: 'svg: use chain', input: () => `<svg ${SVG_NS}><defs><g id="a"><use href="#a"/></g></defs><use href="#a"/></svg>` },
];

const xmlExtras = [
  { name: 'many unterminated comments', input: () => unterminated('<!--') },
  { name: 'many unterminated CDATA sections', input: () => unterminated('<![CDATA[') },
  { name: 'many unterminated processing instructions', input: () => unterminated('<?x ') },
  { name: 'many unterminated start tags', input: () => unterminated('<a b="') },
  { name: 'many unterminated entity references', input: () => '<a>' + '&#x'.repeat(100_000) + '</a>' },
  { name: 'many attributes on one element', input: () => '<a ' + Array.from({ length: 20_000 }, (_, k) => `k${k}="v"`).join(' ') + '/>' },
  {
    name: 'many namespace declarations',
    input: () => '<a ' + Array.from({ length: 20_000 }, (_, k) => `xmlns:p${k}="u${k}"`).join(' ') + '/>',
  },
  { name: 'wide tree of siblings', input: () => '<a>' + '<b/>'.repeat(100_000) + '</a>' },
  { name: 'many errors positions after CR-only lines', input: () => '<a>' + '\r'.repeat(300_000) + '<b></a>' },
];

export const XML_READERS: readonly HostileReader[] = [
  {
    name: 'xml: readXml (@lib/xmlRead)',
    covers: ['core/src/lib/xmlRead.ts:readXml'],
    input: 'text',
    build: xmlBuild,
    nest: nestXml,
    extra: xmlExtras,
    read: (input) => readXml(asText(input)),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'svg: import_svg (execute)',
    covers: ['import_svg'],
    input: 'text',
    build: svgBuild,
    nest: svgNest,
    extra: [...xmlExtras, ...svgExtras],
    read: (input) => importSvgFinite(asText(input)),
    accepts: (result) => (result as { affected: string[] }).affected.length > 0,
  },
  {
    name: 'svg: readSvgScene (core)',
    covers: ['core/src/commands/exchange/svgScene.ts:readSvgScene'],
    input: 'text',
    build: svgBuild,
    nest: svgNest,
    extra: [...xmlExtras, ...svgExtras],
    read: (input) => readSvgScene(asText(input), { sourceUnit: undefined, documentUnit: 'mm', layersFromGroups: true }),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'svg: parsePathData (core)',
    covers: ['core/src/commands/exchange/svgPath.ts:parsePathData'],
    input: 'text',
    build: (records) => repeated('M0 0', (index) => ` l${index % 7} 1 c1 1 2 2 3 3 a2 2 0 0 1 4 0 q1 1 2 0 t3 0 z`, '', records),
    extra: svgExtras.map(({ name, input }) => ({ name, input })),
    read: (input) => parsePathData(asText(input), 2_000_000),
    accepts: (result) => (result as { subpaths: unknown[] }).subpaths.length > 0,
  },
  {
    name: 'svg: parseTransform / parseNumberList / parseColor (core)',
    covers: [
      'core/src/commands/exchange/svgMatrix.ts:parseTransform',
      'core/src/commands/exchange/svgMatrix.ts:parseNumberList',
      'core/src/commands/exchange/svgPaint.ts:parseColor',
    ],
    input: 'text',
    build: (records) => repeated('', (index) => `${index},${index}.5e1 `, '', records),
    extra: [{ name: 'svg: unterminated transform items', input: () => 'translate('.repeat(100_000) }],
    read: (input) => [parseNumberList(asText(input)), parseTransform(asText(input)), parseColor(asText(input))],
    accepts: (result) => (result as unknown[])[0] !== null,
  },
  {
    name: 'xml: QIF parseXml (plm/qif/xml)',
    covers: ['plm/src/qif/xml.ts:parseXml'],
    input: 'text',
    build: xmlBuild,
    nest: nestXml,
    extra: xmlExtras,
    read: (input) => parseQifXml(asText(input)),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'xml: readQifResults (plm/qif/results)',
    covers: ['plm/src/qif/results.ts:readQifResults', 'import_qif_results'],
    input: 'text',
    build: qifBuild,
    extra: xmlExtras,
    read: (input) => readQifResults(asText(input)),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'xml: OpenVSP parseXml (aero/surfacing/vspXml)',
    covers: ['domain-aero/src/surfacing/vspXml.ts:parseXml'],
    input: 'text',
    build: vspBuild,
    nest: nestXml,
    extra: xmlExtras,
    read: (input) => parseVspXml(asText(input)),
    accepts: (result) => typeof result !== 'string',
  },
  {
    name: 'xml: import_openvsp_wing (execute)',
    covers: ['import_openvsp_wing'],
    costly: true,
    input: 'text',
    build: vspBuild,
    nest: nestXml,
    extra: xmlExtras,
    read: (input) => execute(createEmptyDocument(), 'import_openvsp_wing', { text: asText(input) }),
    accepts: (result) => (result as { affected: string[] }).affected.length > 0,
  },
];
