/** Value validation of the convergence studies of a raw analysis case (load path): ids, order, levels, hashes, named values, exception. */

import { stepKeyProblems } from '@lib/replaySurvivors';
import { isRecord } from '@lib/isRecord';
import { ACCEPTABLE_CODES } from './studyException';
import { kindProblem, levelBounds, REFINEMENTS } from './studyKinds';
import { appendAll } from '@lib/appendAll';

const HASH = /^[0-9a-f]{64}$/;
const RESERVED = ['__proto__', 'constructor', 'prototype'];
const QUANTITY_KINDS = ['probe', 'field_max', 'frequency', 'buckling_factor'];

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const positive = (value: unknown): value is number => finite(value) && value > 0;
const text = (value: unknown): value is string => typeof value === 'string' && value !== '';

function namedProblem(value: unknown, where: string): string[] {
  return isRecord(value) && positive(value['value']) && text(value['source']) && typeof value['defaulted'] === 'boolean'
    ? []
    : [`${where} must be { value > 0, source, defaulted }`];
}

function quantityProblem(quantity: unknown, where: string): string[] {
  if (!isRecord(quantity) || typeof quantity['kind'] !== 'string' || !QUANTITY_KINDS.includes(quantity['kind']))
    return [`${where} has an unknown kind`];
  const { kind } = quantity;
  if (kind === 'probe')
    return text(quantity['probeId']) && (quantity['loadCase'] === undefined || text(quantity['loadCase']))
      ? []
      : [`${where} needs a probeId`];
  if (kind === 'field_max')
    return (quantity['field'] === 'von_mises' || quantity['field'] === 'u_mag') && text(quantity['loadCase'])
      ? []
      : [`${where} needs field and loadCase`];
  return Number.isInteger(quantity['mode']) && (quantity['mode'] as number) > 0 ? [] : [`${where} needs a mode >= 1`];
}

function levelProblems(level: unknown, index: number, previousH: number, where: string): string[] {
  const here = `${where}.levels[${index}]`;
  if (!isRecord(level)) return [`${here} is malformed`];
  const problems: string[] = [];
  if (level['index'] !== index) problems.push(`${here}.index must be ${index}`);
  const controls = level['controls'];
  if (
    !isRecord(controls) ||
    !positive(controls['globalSize']) ||
    (controls['order'] !== 1 && controls['order'] !== 2) ||
    !Array.isArray(controls['refinements'])
  )
    problems.push(`${here}.controls is malformed`);
  if (!Number.isInteger(level['elements']) || (level['elements'] as number) <= 0)
    problems.push(`${here}.elements must be a positive integer`);
  if (!positive(level['h']) || level['h'] <= previousH) problems.push(`${here}.h must be > 0 and larger than the finer level's`);
  if (!finite(level['value'])) problems.push(`${here}.value must be finite`);
  for (const key of ['meshHash', 'resultsHash', 'inputHash'])
    if (typeof level[key] !== 'string' || !HASH.test(level[key])) problems.push(`${here}.${key} must be a sha256 hex hash`);
  for (const key of ['solver', 'solverVersion', 'mesher', 'mesherVersion'])
    if (!text(level[key])) problems.push(`${here}.${key} must be text`);
  return problems;
}

/** Errors of one acceptance (on a study, or in the ledger); `levelCount` is the number of levels it covers (undefined: not checked). */
function exceptionProblems(exception: unknown, at: string, levelCount: number | undefined): string[] {
  if (!isRecord(exception)) return [`${at} is malformed`];
  const problems: string[] = [];
  if (!ACCEPTABLE_CODES.some((code) => code === exception['code']))
    problems.push(`${at}.code must be one of ${ACCEPTABLE_CODES.join(', ')}`);
  for (const key of ['justification', 'signer', 'signatureId']) if (!text(exception[key])) problems.push(`${at}.${key} must be text`);
  const signature = exception['signature'];
  if (!isRecord(signature) || !text(signature['nonce'])) problems.push(`${at}.signature must be a signature object with a nonce`);
  const hashes = exception['levelHashes'];
  if (!Array.isArray(hashes) || !hashes.every((hash) => typeof hash === 'string' && HASH.test(hash)))
    problems.push(`${at}.levelHashes must be sha256 hex hashes`);
  else if (levelCount !== undefined && hashes.length !== levelCount)
    problems.push(`${at}.levelHashes must list one hash per level (${levelCount})`);
  if (typeof exception['documentUid'] !== 'string') problems.push(`${at}.documentUid must be text`);
  return problems;
}

/** Errors of one study record. */
function studyProblems(study: unknown, id: string, analysisId: string, where: string): string[] {
  if (!isRecord(study) || study['id'] !== id) return [`${where} is malformed`];
  const problems: string[] = [];
  if (study['analysisId'] !== analysisId) problems.push(`${where}.analysisId must be '${analysisId}'`);
  appendAll(problems, quantityProblem(study['quantity'], `${where}.quantity`));
  if (!text(study['unit'])) problems.push(`${where}.unit must be text`);
  const refinement = study['refinement'];
  if (!REFINEMENTS.some((kind) => kind === refinement)) problems.push(`${where}.refinement must be one of ${REFINEMENTS.join(', ')}`);
  if (!(finite(study['ratio']) && study['ratio'] > 1)) problems.push(`${where}.ratio must be > 1`);
  const measure = study['measure'];
  if (refinement === 'h') {
    if (!isRecord(measure) || !positive(measure['value']) || measure['dimension'] !== 3) problems.push(`${where}.measure is malformed`);
  } else if (measure !== undefined) problems.push(`${where}.measure is only for an 'h' study`);
  appendAll(problems, namedProblem(study['safetyFactor'], `${where}.safetyFactor`));
  if (study['formalOrder'] !== undefined) appendAll(problems, namedProblem(study['formalOrder'], `${where}.formalOrder`));
  if (study['verified'] !== undefined && study['verified'] !== false) problems.push(`${where}.verified must be false when present`);
  const levels = study['levels'];
  const [lowest, highest] = levelBounds(String(refinement));
  if (!Array.isArray(levels) || levels.length < lowest || levels.length > highest)
    problems.push(`${where}.levels must hold ${lowest === highest ? lowest : `${lowest} to ${highest}`} levels`);
  else {
    let previousH = 0;
    levels.forEach((level, index) => {
      appendAll(problems, levelProblems(level, index, previousH, where));
      if (isRecord(level) && positive(level['h'])) previousH = level['h'];
    });
    const mixed = kindProblem(
      String(refinement),
      levels.map((level) => (isRecord(level) ? level['controls'] : undefined)),
    );
    if (mixed !== null) problems.push(`${where}.levels: ${mixed.message}`);
  }
  if (study['exception'] !== undefined)
    appendAll(problems, exceptionProblems(study['exception'], `${where}.exception`, Array.isArray(levels) ? levels.length : undefined));
  return problems;
}

/** Errors of the `studies` / `studyOrder` of one raw analysis case (none when the case has no study). */
export function studyErrors(analysisCase: Record<string, unknown>, analysisId: string, where: string): string[] {
  const { studies, studyOrder } = analysisCase;
  if (studies === undefined && studyOrder === undefined) return [];
  if (!isRecord(studies) || !Array.isArray(studyOrder) || !studyOrder.every((id) => typeof id === 'string'))
    return [`${where}: studies must be a record with a studyOrder id list`];
  const order = studyOrder as string[];
  const problems: string[] = [];
  if (new Set(order).size !== order.length) problems.push(`${where}: duplicate ids in studyOrder`);
  for (const id of order) if (!Object.hasOwn(studies, id)) problems.push(`${where}: study '${id}' is listed but missing`);
  for (const [id, study] of Object.entries(studies)) {
    if (RESERVED.includes(id)) problems.push(`${where}: '${id}' is a reserved name`);
    if (!order.includes(id)) problems.push(`${where}: study '${id}' is missing from studyOrder`);
    appendAll(problems, studyProblems(study, id, analysisId, `${where}.studies['${id}']`));
  }
  return problems;
}

/** Errors of `analysis.exceptionLedger` (absent: none): acceptances kept across replay, each naming its analysis and study. */
export function ledgerErrors(analysis: Record<string, unknown>): string[] {
  const ledger = analysis['exceptionLedger'];
  if (ledger === undefined) return [];
  if (!Array.isArray(ledger)) return ['analysis.exceptionLedger must be a list'];
  return ledger.flatMap((entry, index) => {
    const where = `analysis.exceptionLedger[${index}]`;
    if (!isRecord(entry) || !text(entry['analysisId']) || !text(entry['studyId'])) return [`${where} needs analysisId and studyId`];
    return [...exceptionProblems(entry, where, undefined), ...stepKeyProblems(entry['stepKey'], where)];
  });
}
