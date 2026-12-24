/**
 * `--save`: write a command's `data` payload(s) to disk, generic over the shared conventions: `files[]`,
 * base64 (`BASE64_KEYS`) or text (`TEXT_KEYS`) fields. A `.png` target rasterizes `data.svg`.
 */

import fs from 'fs';
import path from 'path';
import { isRecord } from '@lib/isRecord';
import { nonEmptyString } from '@lib/nonEmptyString';
import { rasterizeSvg } from '../exchange/renderImage';
import { isPlainFileName } from '@core/commands/exchange/plainFileName';
import { isHostedExport } from '../exchange/exportFiles';
import { moveHostedFile } from '../exchange/hostedFile';
import { saveAnimationFiles } from './saveAnimation';
import { saveRenderFiles } from './saveRender';
import { saveStoredImage } from './saveStoredImage';

export interface OutputFile {
  readonly name: string | null; // suggested: `fileName`, or a `name` with an extension
  readonly bytes: Buffer;
}

const BASE64_KEYS = ['stlBase64', 'stepBase64', 'base64', 'image'] as const;
// `csv` last: the table of a report (pid_report, schedules) is the file only when the result carries no other payload
const TEXT_KEYS = ['text', 'step', 'iges', 'stl', 'ifc', 'dxf', 'svg', 'content', 'mtl', 'csv'] as const;

/** The single file a data record carries (base64 or text payload), or null. */
function fileOfRecord(record: Record<string, unknown>): OutputFile | null {
  const bareName = nonEmptyString(record['name']);
  const name =
    nonEmptyString(record['fileName']) ??
    nonEmptyString(record['filename']) ??
    (bareName !== undefined && path.extname(bareName) !== '' ? bareName : null);
  for (const [keys, encoding] of [
    [BASE64_KEYS, 'base64'],
    [TEXT_KEYS, 'utf8'],
  ] as const) {
    const value = keys.map((key) => nonEmptyString(record[key])).find((v) => v !== undefined);
    if (value !== undefined) return { name, bytes: Buffer.from(value, encoding) };
  }
  return null;
}

/** The files carried by a command's `data`; empty when it carries none. */
export function filesOfData(data: unknown): OutputFile[] {
  if (!isRecord(data)) return [];
  const many = data['files'];
  return (Array.isArray(many) ? many.filter(isRecord) : [data]).map(fileOfRecord).filter((file): file is OutputFile => file !== null);
}

/** The svg markup of `data` (data.svg, or civil sheets' svg held in data.text), or undefined. */
function svgOfData(data: unknown): string | undefined {
  if (!isRecord(data)) return undefined;
  const text = nonEmptyString(data['text']);
  return nonEmptyString(data['svg']) ?? (text?.trimStart().startsWith('<svg') === true ? text : undefined);
}

/** PNG of `svg` (sized by `data.width`); null on rasterization failure. */
function pngOfSvg(svg: string, data: unknown): OutputFile | null {
  const base64 = rasterizeSvg(svg, isRecord(data) && typeof data['width'] === 'number' ? data['width'] : undefined);
  return base64 === null ? null : { name: null, bytes: Buffer.from(base64, 'base64') };
}

/**
 * `export_obj --save x.obj` names its material library `x` (saved beside it as x.mtl).
 * `export_gltf --save x.glb` must run with binary=true (its text payload is JSON glTF otherwise); `.gltf` with binary=false.
 * Explicit `binary` params win; any other command or target is returned as is.
 */
export function withSaveDefaults(name: string, params: unknown, save: string | undefined): unknown {
  if (name === 'export_obj' && save !== undefined && path.extname(save).toLowerCase() === '.obj') {
    const base = path.basename(save, path.extname(save)).replace(/[^A-Za-z0-9_.-]/g, '_');
    return isRecord(params) && 'mtlName' in params ? params : { ...(isRecord(params) ? params : {}), mtlName: base };
  }
  if (name !== 'export_gltf' || save === undefined || (isRecord(params) && 'binary' in params)) return params;
  const extension = path.extname(save).toLowerCase();
  if (extension !== '.glb' && extension !== '.gltf') return params;
  return { ...(isRecord(params) ? params : {}), binary: extension === '.glb' };
}

/** The safe relative path segments of a suggested name: `meshes/a.stl` keeps its folder (URDF references it), `..`, `.` and absolute prefixes are dropped. */
function relativeParts(name: string): string[] {
  const parts = name.split(/[\\/]+/).filter((part) => part !== '' && part !== '.' && part !== '..' && !/^[A-Za-z]:$/.test(part));
  return parts.length > 0 ? parts : [path.basename(name)];
}

/** Module files of `data.modules` ([{ path, text }], export_design) as output files; none when absent. */
function moduleFilesOf(data: unknown): OutputFile[] {
  const modules = isRecord(data) ? data['modules'] : undefined;
  if (!Array.isArray(modules)) return [];
  return modules
    .filter(isRecord)
    .flatMap((m) =>
      typeof m['path'] === 'string' && typeof m['text'] === 'string' ? [{ name: m['path'], bytes: Buffer.from(m['text'], 'utf8') }] : [],
    );
}

export interface SavedFile {
  readonly path: string;
  readonly bytes: number;
  /** Set when the file differs from what was asked (e.g. the .svg saved because the .png could not be rasterized). */
  readonly note?: string;
}

/** The host file a command wrote itself (`data.file = { path, bytes }`, e.g. `export_3mf` toFile), or null. */
function hostedFileOf(data: unknown, exportDir?: string): { path: string; bytes: number; name: string | null } | null {
  if (!isRecord(data)) return null;
  const file = data['file'];
  if (!isRecord(file) || typeof file['path'] !== 'string' || typeof file['bytes'] !== 'number' || !isHostedExport(file['path'], exportDir))
    return null;
  return { path: file['path'], bytes: file['bytes'], name: nonEmptyString(data['fileName']) ?? null };
}

/** Moves the host file to `target` (a directory keeps the suggested name). */
function saveHostedFile(hosted: { path: string; bytes: number; name: string | null }, target: string): SavedFile[] {
  const directory = target.endsWith('/') || (fs.existsSync(target) && fs.statSync(target).isDirectory());
  const destination = directory ? path.join(target, hosted.name ?? path.basename(hosted.path)) : target;
  fs.mkdirSync(path.dirname(path.resolve(destination)), { recursive: true });
  moveHostedFile(hosted.path, destination);
  return [{ path: destination, bytes: hosted.bytes }];
}

/**
 * Write `data`'s payload: one file -> `target` path (or a directory: suggested name); several -> `target` dir (created).
 * `exportDir`: the folder a hosted file must be in (default: the host's own export folder).
 * @failure no payload in data / several files but target is an existing file -> Error
 */
export function saveDataFiles(data: unknown, target: string, exportDir?: string, tool?: string): SavedFile[] {
  return [...saveMainFiles(data, target, exportDir, tool), ...saveObjMaterials(data, target)];
}

/** The MTL library and texture images of an `export_obj` result beside `x.obj`, named as the OBJ's `mtllib` / `map_Kd` lines say (the one place sibling files are written). */
function saveObjMaterials(data: unknown, target: string): SavedFile[] {
  const mtl = isRecord(data) ? nonEmptyString(data['mtl']) : undefined;
  const text = isRecord(data) ? nonEmptyString(data['text']) : undefined;
  if (mtl === undefined || text === undefined || path.extname(target).toLowerCase() !== '.obj') return [];
  const library = /^mtllib ([A-Za-z0-9_.-]+)\s*$/m.exec(text)?.[1];
  if (library === undefined) return [];
  const folder = path.dirname(target);
  fs.writeFileSync(path.join(folder, library), mtl);
  const saved: SavedFile[] = [{ path: path.join(folder, library), bytes: Buffer.byteLength(mtl) }];
  const textures = isRecord(data) && Array.isArray(data['textureFiles']) ? data['textureFiles'].filter(isRecord) : [];
  for (const texture of textures) {
    const name = nonEmptyString(texture['fileName']);
    const base64 = nonEmptyString(texture['base64']);
    if (name === undefined || base64 === undefined || !isPlainFileName(name)) continue;
    const bytes = Buffer.from(base64, 'base64');
    fs.writeFileSync(path.join(folder, name), bytes);
    saved.push({ path: path.join(folder, name), bytes: bytes.length });
  }
  return saved;
}

function saveMainFiles(data: unknown, target: string, exportDir?: string, tool?: string): SavedFile[] {
  const stored = tool === 'compare_to_photo' ? saveStoredImage(data, target) : null;
  if (stored !== null) return [stored];
  const render = saveRenderFiles(data, target, exportDir);
  if (render !== null) return render;
  const hosted = hostedFileOf(data, exportDir);
  if (hosted !== null) return saveHostedFile(hosted, target);
  const animation = saveAnimationFiles(filesOfData(data), target);
  if (animation !== null) return animation;
  const wantsPng = path.extname(target).toLowerCase() === '.png';
  const svg = wantsPng ? svgOfData(data) : undefined;
  const png = svg !== undefined ? pngOfSvg(svg, data) : null;
  if (svg !== undefined && png === null) {
    const svgPath = target.replace(/\.png$/i, '.svg');
    fs.mkdirSync(path.dirname(path.resolve(svgPath)), { recursive: true });
    const bytes = Buffer.from(svg, 'utf8');
    fs.writeFileSync(svgPath, bytes);
    return [
      {
        path: svgPath,
        bytes: bytes.length,
        note: `rasterizing the svg failed (resvg could not render it); saved the .svg instead of ${target}`,
      },
    ];
  }
  // never text into a .png: its picture is the rasterized svg, or a PNG the command returned itself (data.image, capture_viewport)
  const picture = isRecord(data) && nonEmptyString(data['image']) !== undefined ? filesOfData({ image: data['image'] }) : [];
  const files = wantsPng ? (svg !== undefined ? (png !== null ? [png] : []) : picture) : filesOfData(data);
  if (files.length === 0) {
    throw new Error(
      wantsPng
        ? 'the result has no data.svg (use render_view or a sheet export for --save *.png).'
        : 'the result carries no file payload to save (no data.files / text / dxf / svg / base64 field).',
    );
  }
  const targetIsDirectory = files.length > 1 || target.endsWith('/') || (fs.existsSync(target) && fs.statSync(target).isDirectory());
  if (targetIsDirectory) fs.mkdirSync(target, { recursive: true });
  else fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  const write = (file: OutputFile, filePath: string): SavedFile => {
    fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
    fs.writeFileSync(filePath, file.bytes);
    return { path: filePath, bytes: file.bytes.length };
  };
  const saved = files.map((file, index) =>
    write(file, targetIsDirectory ? path.join(target, ...relativeParts(file.name ?? `file-${index + 1}`)) : target),
  );
  const base = targetIsDirectory ? target : path.dirname(target);
  return [...saved, ...moduleFilesOf(data).map((file) => write(file, path.join(base, ...relativeParts(file.name ?? 'module.lld'))))];
}

/** `data` with file payloads replaced by a short marker: the agent keeps the metadata, not megabytes of text. */
export function withoutPayloads(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(withoutPayloads);
  if (!isRecord(data)) return data;
  const payloadKeys: ReadonlySet<string> = new Set([...BASE64_KEYS, ...TEXT_KEYS]);
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) =>
      payloadKeys.has(key) && typeof value === 'string'
        ? [key, `<${value.length} chars, saved>`]
        : [
            key,
            key === 'modules' && Array.isArray(value)
              ? value.map(withoutPayloads)
              : key === 'files' || key === 'textureFiles'
                ? withoutPayloads(value)
                : value,
          ],
    ),
  );
}

/** Payload strings longer than this are not printed inline (the text cap would cut them silently). */
const MAX_INLINE_PAYLOAD_CHARS = 20_000;

/**
 * `data` for text output without --save: file payloads past `MAX_INLINE_PAYLOAD_CHARS` become a
 * note giving their full size and telling the user to rerun with `--save <path>`.
 * @pure
 */
export function elideLargePayloads(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(elideLargePayloads);
  if (!isRecord(data)) return data;
  const payloadKeys: ReadonlySet<string> = new Set([...BASE64_KEYS, ...TEXT_KEYS]);
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) =>
      payloadKeys.has(key) && typeof value === 'string' && value.length > MAX_INLINE_PAYLOAD_CHARS
        ? [key, `<${value.length} chars; not shown, rerun with --save <path> to write the full file>`]
        : [key, key === 'files' || key === 'textureFiles' ? elideLargePayloads(value) : value],
    ),
  );
}
