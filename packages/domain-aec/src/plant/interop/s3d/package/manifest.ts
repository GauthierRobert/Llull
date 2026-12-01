/**
 * `manifest.json` of the package (plant 11 S3D, TECHNICAL_SPEC §5.11): the units, coordinate system, conventions, mapping tables with their hashes, every file
 * with sha256 and byte count, the load order, the open questions the output depends on, and the forced / change-set facts.
 * @invariant canonical: keys sorted at every depth; no wall-clock value (the timestamp is a parameter); the manifest does not list itself
 */

import { canonicalJson } from '@lib/canonicalJson';
import type { S3dCounts, S3dStatus } from '../rules/engine';
import type { ForcedRule } from '../rules/gate';
import type { S3dRoute } from '../rules/types';
import type { S3dModel } from '../model';
import { profileHash } from '../profileMerge';
import type { ChangeSet, ObjectHash } from './changeSet';
import { CREATE_ONLY_NOTE } from './changeSet';
import { LOAD_ORDER, REPORT_NAME, type PackageFile } from './layout';

/** Open questions (FUNCTIONAL_SPEC §11) each route's output depends on; every one is unconfirmed until a licensed site answers. */
const OPEN_QUESTIONS: Readonly<Record<S3dRoute, readonly string[]>> = {
  reference: ['OQ-S3D-01', 'OQ-S3D-02', 'OQ-S3D-03'],
  steel: ['OQ-S3D-04', 'OQ-S3D-05', 'OQ-S3D-07'],
  piping: ['OQ-S3D-08', 'OQ-S3D-10'],
  equipment: ['OQ-S3D-06', 'OQ-S3D-11', 'OQ-S3D-12'],
  pid: ['OQ-S3D-14'],
};

export interface ManifestInput {
  readonly s3d: S3dModel;
  readonly files: readonly PackageFile[];
  readonly routes: readonly S3dRoute[];
  readonly status: S3dStatus;
  readonly counts: S3dCounts;
  readonly forced: boolean;
  readonly forceReason: string | null;
  readonly forcedRules: readonly ForcedRule[];
  readonly timestamp: string;
  readonly objects: readonly ObjectHash[];
  readonly changeSet: ChangeSet | null;
  readonly previousTimestamp: string;
}

export const unconfirmedOf = (routes: readonly S3dRoute[]): string[] =>
  [...new Set(routes.flatMap((route) => OPEN_QUESTIONS[route]))].sort();

/** The tables with rows, sorted by kind (import order never changes the manifest). */
const tableEntries = (s3d: S3dModel): Array<{ kind: string; sha256: string; rows: number; unverified: boolean }> =>
  Object.values(s3d.tables)
    .flatMap((table) =>
      table === undefined ? [] : [{ kind: table.kind, sha256: table.source.sha256, rows: table.rows.length, unverified: table.unverified }],
    )
    .sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));

export function buildManifest(input: ManifestInput): Record<string, unknown> {
  const { profile } = input.s3d;
  return {
    format: 'llull-s3d-package/1',
    target: {
      product: profile.target.product,
      alsoKnownAs: 'Octave Forte 3D',
      version: profile.target.version,
      ...(profile.target.sipVersion === undefined ? {} : { sipVersion: profile.target.sipVersion }),
    },
    units: { length: profile.units.length, npdSystem: profile.units.npdSystem, angle: 'deg' },
    coordinateSystem: {
      axes: 'E,N,El (Z up)',
      offsetM: profile.origin.offsetM,
      rotationDeg: profile.origin.rotationDeg,
      mode: profile.origin.mode,
    },
    conventions: {
      nozzleDirection: 'outward unit vector at the flange face',
      cardinalPoint: 5,
      pcf: 'hand-off, not a native Smart 3D import',
    },
    profileHash: profileHash(profile),
    tables: tableEntries(input.s3d),
    files: input.files.map((file) => ({
      name: file.name,
      route: file.route,
      sha256: file.sha256,
      bytes: file.bytes,
      ...(file.schema === undefined ? {} : { schema: file.schema }),
    })),
    loadOrder: LOAD_ORDER.filter((route) => input.routes.includes(route)),
    validation: { status: input.status, counts: input.counts, report: REPORT_NAME },
    forced: input.forced,
    forceReason: input.forceReason,
    forcedRules: input.forcedRules,
    unconfirmed: unconfirmedOf(input.routes),
    objects: input.objects,
    ...(input.changeSet === null
      ? {}
      : {
          changeSet: { counts: input.changeSet.counts, deleted: input.changeSet.deleted, previousTimestamp: input.previousTimestamp },
          notes: input.routes.includes('steel') ? [CREATE_ONLY_NOTE] : [],
        }),
    generator: 'llull',
    timestamp: input.timestamp,
  };
}

/** Pretty-printed canonical JSON (keys sorted, two-space indent, trailing newline). */
export const manifestText = (value: unknown): string => `${JSON.stringify(JSON.parse(canonicalJson(value)), null, 2)}\n`;
