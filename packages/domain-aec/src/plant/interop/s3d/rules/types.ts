/**
 * Rule engine types (plant 11 S3D, TECHNICAL_SPEC §3.3, §5.1): a rule is data plus a pure `check` over a read-only view; one file per area
 * (`gen.ts`, `ref.ts`, `stl.ts`, `pip.ts`, `eqp.ts`, `dat.ts`, `pid.ts`) exports a list of rules (C6: a new rule is a new entry, not a branch).
 */

import type { CadDocument } from '@core/model/types';
import type { S3dModel, S3dSeverity } from '../model';

export const S3D_ROUTES = ['reference', 'steel', 'piping', 'equipment', 'pid'] as const;
export type S3dRoute = (typeof S3D_ROUTES)[number];

export const S3D_LAYERS = ['L0', 'L1', 'L2', 'L3', 'L4'] as const;
/** L0 syntax of the written text, L1 model integrity, L2 target profile, L3 mapping completeness, L4 re-parse self-check. `meta`: no layer (GEN-14/15, *-HANDOFF notes). */
export type S3dLayer = (typeof S3D_LAYERS)[number] | 'meta';

/** Evidence that the target needs the rule: L = decided by llull data alone (closed form, project table or profile value), A / B / C = source grades. */
export type S3dGrade = 'L' | 'A' | 'B' | 'C';

/** A file a writer produced, handed to the L0 / L4 rules of its route. `meta` = what the writer intended (counts, ids), narrowed by the route's rules. */
export interface WrittenFile {
  readonly name: string;
  readonly route: S3dRoute;
  readonly format: 'ifc' | 'pcf' | 'cis2' | 'sdnf' | 'csv' | 'xlsx' | 'json' | 'dexpi' | 'step' | 'text';
  /** Text content (base64 for a binary format). */
  readonly content: string;
  /** L4 result of the writer's independent re-parse (S3D-GEN-12 / 13) and of a second in-memory write (S3D-GEN-08). */
  readonly selfCheck: WrittenSelfCheck;
  readonly meta?: unknown;
}

export interface WrittenSelfCheck {
  /** Null when the independent reader parsed the file. */
  readonly parseError: string | null;
  /** Re-parsed counts / ids / names that differ from the model view the writer used, one line each. */
  readonly mismatches: readonly string[];
  /** A second in-memory write gave the same bytes (same GUIDs / ids). */
  readonly stable: boolean;
}

export interface S3dRuleView {
  readonly doc: CadDocument;
  /** Null when no profile is set (S3D-GEN-01). */
  readonly s3d: S3dModel | null;
  readonly routes: readonly S3dRoute[];
  /** Entity / plant object ids in scope (hierarchy `scope` param); undefined = the whole document. */
  readonly scope?: ReadonlySet<string> | undefined;
  /** Files under self-check (L0 / L4); absent in `check_s3d_export`. */
  readonly written?: readonly WrittenFile[] | undefined;
  /** The caller passed `confirmExportControlled` (S3D-GEN-09 stays silent); absent / false = not confirmed. */
  readonly exportControlConfirmed?: boolean | undefined;
  /** Error rules an export was forced past, with their finding counts (S3D-GEN-14); absent = not forced. */
  readonly forcedRules?: readonly { readonly ruleId: string; readonly count: number }[] | undefined;
}

/** What a rule's check reports; the engine stamps rule id, code, severity, layer and grade. */
export interface S3dHit {
  readonly ids?: readonly string[];
  readonly paths?: readonly string[];
  readonly message: string;
  /** Overrides the rule's default fix hint. */
  readonly fixHint?: string;
  /** Code of the reused check the hit comes from (`P3D_*`, `DAT_*`, `RTE_*`). */
  readonly sourceCode?: string;
}

export interface S3dRule {
  readonly id: string;
  readonly code: string;
  readonly routes: readonly S3dRoute[];
  readonly layer: S3dLayer;
  readonly severity: S3dSeverity;
  readonly grade: S3dGrade;
  /** L0 / L4 self-check errors: never forceable (FR-S3D-07). */
  readonly unforceable: boolean;
  /** May the profile lower the severity? (FR-S3D-25; raising is always allowed). */
  readonly overridable: boolean;
  readonly sources: readonly string[];
  readonly fixHint: string;
  readonly check: (view: S3dRuleView) => readonly S3dHit[];
}

export interface S3dFinding {
  readonly ruleId: string;
  readonly code: string;
  readonly severity: S3dSeverity;
  readonly layer: S3dLayer;
  readonly grade: S3dGrade;
  readonly routes: readonly S3dRoute[];
  readonly unforceable: boolean;
  readonly ids: readonly string[];
  readonly paths: readonly string[];
  readonly message: string;
  readonly fixHint: string;
  readonly sourceCode?: string;
}
