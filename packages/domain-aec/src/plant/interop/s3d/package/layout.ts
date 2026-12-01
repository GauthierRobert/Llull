/** Package layout (plant 11 S3D, TECHNICAL_SPEC §7.1): relative file names, the file record `--save` writes, the load order. */

import { sha256Hex } from '@lib/sha256';
import { fileSlug } from '../../../../building/model';
import type { S3dRoute, WrittenFile, WrittenSelfCheck } from '../rules/types';

export const MANIFEST_NAME = 'manifest.json';
export const REPORT_NAME = 'validation-report.json';
export const CHANGES_NAME = 'changes.csv';
/** The order a Smart 3D administrator loads the routes in: reference model, steel, equipment, piping, P&ID. */
export const LOAD_ORDER: readonly S3dRoute[] = ['reference', 'steel', 'equipment', 'piping', 'pid'];

export type PackageRoute = S3dRoute | 'package';

/** One file of `data.files[]`: text in `content`, binary in `base64` (the field names `--save` writes files from). */
export interface PackageFile {
  readonly name: string;
  readonly route: PackageRoute;
  readonly format: WrittenFile['format'];
  readonly content?: string;
  readonly base64?: string;
  readonly sha256: string;
  readonly bytes: number;
  /** The schema string of an IFC / CIS/2 / SDNF / PCF file, for the manifest. */
  readonly schema?: string;
  /** Data rows of a sheet. */
  readonly rows?: number;
  readonly selfCheck?: WrittenSelfCheck;
  readonly meta?: unknown;
}

const encoder = new TextEncoder();

export interface FileExtras {
  readonly schema?: string;
  readonly rows?: number;
  readonly selfCheck?: WrittenSelfCheck;
  readonly meta?: unknown;
}

/** A text file record (sha256 and byte count of the UTF-8 text). */
export const textFile = (
  name: string,
  route: PackageRoute,
  format: WrittenFile['format'],
  content: string,
  extras: FileExtras = {},
): PackageFile => ({ name, route, format, content, sha256: sha256Hex(content), bytes: encoder.encode(content).length, ...extras });

/** `<folder>/<name>`, the folder of a route's files. */
export const inFolder = (folder: string, name: string): string => `${folder}/${name.replace(/^\/+/, '')}`;

/** File stem of the reference and steel files: the hierarchy node of the scope, else the project name. */
export const scopeStem = (scope: string | undefined, projectName: string): string => fileSlug(scope ?? projectName, 'llull');

/** A written file for the rules (L0 / L4): the record's text with its self-check; a binary file has no text rule. */
export const writtenOf = (file: PackageFile, fallbackCheck: WrittenSelfCheck): WrittenFile => ({
  name: file.name,
  route: file.route === 'package' ? 'equipment' : file.route,
  format: file.format,
  content: file.content ?? file.base64 ?? '',
  selfCheck: file.selfCheck ?? fallbackCheck,
  ...(file.meta === undefined ? {} : { meta: file.meta }),
});
