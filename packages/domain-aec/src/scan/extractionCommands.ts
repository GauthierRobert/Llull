/**
 * commit_asbuilt_extraction / accept_asbuilt_extraction (TECHNICAL_SPEC §4.1, FR-SCN-13, 22): the numbers of a fit become an as-built pipe
 * run through add_pipe_run (L10: composed with execute); the commit holds every value, so replay never reads the cloud (TR-SCN-04).
 */

import type { ExtractionRecord } from '@aec/scan/types';
import type { Mat4 } from '@core/model/pointCloud';
import type { CommandResult } from '@core/commands/types';
import { defineCommand, z } from '@core/commands/schema';
import { changed } from '@core/commands/noop';
import { execute } from '@core/commands/registry';
import { fromMm } from '@core/model/units';
import { canonicalJson } from '@lib/canonicalJson';
import { nextId } from '@lib/id';
import { withDocumentUid } from '@core/model/documentUid';
import { sha256Hex } from '@lib/sha256';
import { getBuilding, resolveLevel } from '../building/model';
import { levelIdParam } from '../building/levelParams';
import { gateAcceptance, missingSubject, refused } from './acceptanceGate';
import { refuseScan } from './codes';
import { extractionHash, unverifiedReasons, type PendingExtraction } from './extraction';
import { MEMBER_ROLES } from '../industrial/common/memberSupport';
import { commitSteelMember } from './steelCommit';
import { sameTransform } from './mat4';
import { findCloud, fromM, scanOf, withScan } from './model';
import { regionSpec } from './region';
import { regionParam } from './schemas';

const extractionParam = z
  .object({
    kind: z
      .enum(['pipe', 'steel_member'])
      .describe('Extraction kind: pipe (extract_pipes, trace_pipe_centreline) or steel_member (fit_steel_member).'),
    cloudId: z.string().describe('Cloud the fit was made on.'),
    assetKey: z.string().describe('Asset key of that cloud.'),
    region: regionParam,
    fit: z
      .record(z.string(), z.unknown())
      .describe('Native fit, metres, document frame: a cylinder (pipe) or { profile, start, end, roll, ... } (steel member).'),
    snapped: z
      .object({
        table: z.literal('en10220').describe('Size table.'),
        dn: z.number().nullable().describe('Snapped DN, or null (no standard size).'),
        odMm: z.number().describe('Table OD (or the measured OD when dn is null), mm.'),
        toleranceMm: z.number().describe('Snap tolerance, mm.'),
        defaulted: z.boolean().describe('Whether the tolerance is the named default.'),
      })
      .optional()
      .describe('DN snap of extract_pipes.'),
    cloudTransform: z.array(z.number()).length(16).describe('Cloud transform at fit time.'),
    unverified: z.boolean().describe('Unverified at fit time.'),
    unverifiedReasons: z.array(z.string()).describe('Why.'),
    provenance: z
      .object({
        method: z.string().describe('Method.'),
        algorithmVersion: z.string().describe('Binary and algorithm.'),
        seed: z.number().optional().describe('RANSAC seed.'),
        device: z.enum(['cpu', 'gpu']).optional().describe('Device.'),
        deterministic: z.boolean().optional().describe('Reproducible numbers.'),
      })
      .describe('Provenance.'),
    extractionHash: z.string().describe('sha256 of the canonical content.'),
  })
  .describe(
    'data.extractions[i].extraction of extract_pipes, trace_pipe_centreline or fit_steel_member (or data.extraction of fit_primitive kind cylinder), unchanged.',
  );

const vec = (value: unknown): number[] | null =>
  Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === 'number') ? (value as number[]) : null;

/**
 * @affects 1 extraction record + the pipe run add_pipe_run (kind pipe) or the steel member add_steel_member (kind steel_member) creates (affected: [extractionId, elementId]), flagged asBuilt
 * @invariant a traced extraction (fit.centreline from trace_pipe_centreline) routes ONE run through every PI; else start -> end. The extraction hash matches its content, else refused; unverified = the record's reasons + the cloud's registration status now
 * @failure hash mismatch -> SCN_EXTRACTION_TAMPERED; unknown cloud -> SCN_CLOUD_NOT_FOUND; already committed -> SCN_EXTRACTION_DUPLICATE;
 *   a fit without start / end / radius (pipe) or profile / start / end / roll (steel) -> SCN_PARAM_INVALID; a steel profile not in the catalogue -> SCN_STEEL_PROFILE_UNKNOWN;
 *   add_pipe_run / add_steel_member refusals are passed on
 */
export const commitAsbuiltExtraction = defineCommand({
  name: 'commit_asbuilt_extraction',
  description:
    'Turn an extraction into an as-built element. A STEEL MEMBER extraction (fit_steel_member data.extractions[0].extraction) becomes an as-built ' +
    'add_steel_member: its profile designation is matched to the catalogue ignoring case, spaces, hyphens and underscores ("IPE 300" = "IPE300"), an unknown ' +
    'designation is refused by name (SCN_STEEL_PROFILE_UNKNOWN), role defaults to column (axis within 15 degrees of vertical) else beam. A PIPE extraction (from ' +
    'extract_pipes, trace_pipe_centreline or fit_primitive kind cylinder) becomes an as-built pipe run: add_pipe_run from the fitted ends ' +
    '(z relative to the level), DN from the snap (else the measured OD), flagged asBuilt with the extraction id and unverified when the ' +
    'cloud registration is unverified or the fit quality is low. The extraction record is stored with its provenance. Pass the extraction ' +
    'unchanged: its hash is checked (SCN_EXTRACTION_TAMPERED). Fabrication use needs a reviewer: accept_asbuilt_extraction.',
  params: z.object({
    extraction: extractionParam,
    line: z.string().optional().describe('Pipe extractions: line number of the as-built run, e.g. "L-101". Ignored for a steel member.'),
    service: z.string().optional().describe('Pipe extractions: fluid / service. Default "process". Ignored for a steel member.'),
    role: z
      .enum([...MEMBER_ROLES])
      .optional()
      .describe(
        'Steel member extractions: structural role. Default column when the axis is within 15 degrees of vertical, else beam. Ignored for a pipe.',
      ),
    levelId: levelIdParam,
  }),
  run: (doc, { extraction, line, service, role, levelId }, ctx): CommandResult => {
    const command = 'commit_asbuilt_extraction';
    const pending: PendingExtraction = { ...extraction, region: regionSpec(extraction.region) } as PendingExtraction;
    if (extractionHash(pending) !== extraction.extractionHash)
      return refuseScan(
        doc,
        command,
        'SCN_EXTRACTION_TAMPERED',
        'the extraction does not match its hash',
        [extraction.cloudId],
        ['extraction.extractionHash'],
      );
    const cloud = findCloud(doc, extraction.cloudId);
    if (cloud === undefined)
      return refuseScan(
        doc,
        command,
        'SCN_CLOUD_NOT_FOUND',
        `no attached cloud '${extraction.cloudId}'`,
        [extraction.cloudId],
        ['extraction.cloudId'],
      );
    if (!sameTransform(cloud.transform, extraction.cloudTransform as Mat4))
      return refuseScan(
        doc,
        command,
        'SCN_EXTRACTION_STALE',
        `cloud ${cloud.id} moved since the fit: the extraction is in its old frame`,
        [cloud.id],
        ['extraction.cloudTransform'],
      );
    const scan = scanOf(doc);
    const twin = Object.values(scan.extractions).find((e) => e.extractionHash === extraction.extractionHash);
    if (twin !== undefined)
      return refuseScan(doc, command, 'SCN_EXTRACTION_DUPLICATE', `already committed as ${twin.id}`, [twin.id], ['extraction']);
    const reasons = [...new Set([...extraction.unverifiedReasons, ...unverifiedReasons(scan, cloud, [])])];
    if (extraction.kind === 'steel_member') return commitSteelMember(doc, ctx, { command, pending, reasons, role, levelId });
    const [start, end, radius] = [vec(extraction.fit['start']), vec(extraction.fit['end']), extraction.fit['radius']];
    const traced = Array.isArray(extraction.fit['centreline']) ? extraction.fit['centreline'].map(vec) : null;
    if (start === null || end === null || typeof radius !== 'number' || (traced !== null && (traced.length < 2 || traced.includes(null))))
      return refuseScan(
        doc,
        command,
        'SCN_PARAM_INVALID',
        'the fit has no start / end / radius (commit a cylinder extraction)',
        [cloud.id],
        ['extraction.fit'],
      );
    const level = resolveLevel(doc, getBuilding(doc), levelId);
    const elevation = level.ok ? level.level.elevation : 0;
    const insulation = typeof extraction.fit['insulationThicknessM'] === 'number' ? extraction.fit['insulationThicknessM'] : 0;
    const diameter = extraction.snapped !== undefined ? fromMm(doc, extraction.snapped.odMm) : fromM(doc, 2 * (radius - insulation));
    const id = nextId('ext');
    const at = (p: number[]): number[] => [fromM(doc, p[0] ?? 0), fromM(doc, p[1] ?? 0), fromM(doc, p[2] ?? 0) - elevation];
    const added = execute(
      doc,
      'add_pipe_run',
      {
        points: traced !== null ? traced.map((p) => at(p ?? start)) : [at(start), at(end)],
        diameter,
        ...(extraction.snapped?.dn != null ? { dn: extraction.snapped.dn } : {}),
        ...(line !== undefined ? { line } : {}),
        service: service ?? 'process',
        ...(levelId !== undefined ? { levelId } : {}),
        asBuilt: { extractionId: id, unverified: reasons.length > 0 },
      },
      ctx,
    );
    if (added.affected.length === 0) return { ...added, document: doc, summary: `${command}: ${added.summary}` };
    const elements = added.document.building?.elements ?? {};
    const record: ExtractionRecord = {
      ...pending,
      unverified: reasons.length > 0,
      unverifiedReasons: reasons,
      id,
      createdElementIds: added.affected.filter((created) => Object.hasOwn(elements, created)),
      status: 'computed',
    };
    const after = scanOf(added.document);
    return changed(
      withScan(added.document, { ...after, extractions: { ...after.extractions, [id]: record } }),
      `Committed extraction ${id}: as-built pipe ${added.affected.join(', ')}${reasons.length > 0 ? ` (unverified: ${reasons.join('; ')})` : ''}. Review before fabrication (accept_asbuilt_extraction).`,
      [id, ...added.affected],
    );
  },
});

/** The payload a reviewer signs to accept an extraction in the document `documentUid`. */
export const extractionPayload = (record: ExtractionRecord, documentUid: string, nonce: string): string =>
  sha256Hex(
    canonicalJson(
      withDocumentUid(
        { act: 'accept_asbuilt_extraction', extractionId: record.id, extractionHash: record.extractionHash, nonce },
        documentUid,
      ),
    ),
  );

/**
 * @affects 1 extraction record: status accepted with the verified signer (affected: [extractionId]) and 1 entry in scan.acceptanceLedger
 * @invariant the param is `confirmation` (never reaches the history: execute records { verified: true }); accepted only with a signature verified by the port over
 *   sha256 of canonical { act, documentUid, extractionId, extractionHash, nonce } (the nonce is chosen by the signer, so an act can be signed again after an undo), spent once (a retry is SCN_HUMAN_GATE); a replay honours a recorded step only from
 *   `scan.acceptanceLedger` (kept by replaySeed; same extraction, payload and this document's uid, re-verified when a port is installed), spends nothing,
 *   and a document with another uid loses the acceptance
 * @failure no port / no confirmation / bad or used signature -> SCN_HUMAN_GATE (an agent always lands here); a document without uid -> SCN_DOCUMENT_UNIDENTIFIED;
 *   unknown id -> SCN_EXTRACTION_NOT_FOUND (refusals, document unchanged)
 */
export const acceptAsbuiltExtraction = defineCommand({
  name: 'accept_asbuilt_extraction',
  description:
    'Accept a committed as-built extraction for fabrication use (field-verified tie-in): recorded only when the signature verifies ' +
    'against the signing port. HUMAN-ONLY. An agent always gets SCN_HUMAN_GATE with the document unchanged: hand it to the reviewer.',
  params: z.object({
    extractionId: z.string().describe('Extraction id (affected[0] of commit_asbuilt_extraction).'),
    confirmation: z
      .unknown()
      .optional()
      .describe('Human signature object over the extraction payload; agents cannot produce one. Never written to the history.'),
  }),
  run: (doc, { extractionId, confirmation }, ctx): CommandResult => {
    const command = 'accept_asbuilt_extraction';
    const scan = scanOf(doc);
    const record = Object.hasOwn(scan.extractions, extractionId) ? scan.extractions[extractionId] : undefined;
    if (record === undefined)
      return missingSubject(doc, ctx, confirmation, {
        command,
        code: 'SCN_EXTRACTION_NOT_FOUND',
        targetId: extractionId,
        param: 'extractionId',
        message: `no extraction '${extractionId}'`,
      });
    const signer = gateAcceptance(doc, ctx, confirmation, {
      command,
      targetId: extractionId,
      payloadFor: (documentUid, nonce) => extractionPayload(record, documentUid, nonce),
    });
    if (refused(signer)) return signer;
    const accepted: ExtractionRecord = {
      ...record,
      status: 'accepted',
      acceptedBy: { signer: signer.signer, signatureId: signer.signatureId },
    };
    return changed(
      withScan(doc, signer.ledgered({ ...scan, extractions: { ...scan.extractions, [extractionId]: accepted } })),
      `Extraction ${extractionId} accepted by ${signer.signer}.`,
      [extractionId],
    );
  },
});
