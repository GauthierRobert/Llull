/** Resolution of winder / spiral parameters into the stair geometry, shared by the add_* commands and update_radial_stair (06 STA §13.17). */

import type { CadDocument, Vec3 } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { fromMm, toMm } from '@core/model/units';
import { round } from '../../../shared/numeric';
import { findProfile } from '../../../steel/profiles';
import { RULESET_NAMES, type RulesetName } from '../rules/ruleTable';
import { defaultWidthMm, stringerAndTread, type Fail } from '../stair/steelStairPhases';
import { stairSizes } from '../stair/steelStairMeasure';
import type { StairParams } from '../stair/steelStairParams';
import { secondFlightTreads, spiralGeometry, winderGeometry } from './radialLayout';
import { riseFor, type RadialResolved } from './radialCommit';

export type Resolved = { readonly ok: true; readonly value: RadialResolved } | { readonly ok: false; readonly result: CommandResult };

export interface WinderParams {
  readonly start: Vec3;
  readonly angle?: number | undefined;
  readonly rise: number;
  readonly riserMax: number;
  readonly going: number;
  readonly straightTreads: number;
  readonly winders: number;
  readonly turn: 'left' | 'right';
  readonly width?: number | undefined;
  readonly walklineOffset?: number | undefined;
  readonly stringerProfile?: string | undefined;
  readonly tread?: StairParams['tread'];
  readonly rulesets?: ReadonlyArray<RulesetName> | undefined;
}

export interface SpiralParams {
  readonly start: Vec3;
  readonly angle?: number | undefined;
  readonly rise: number;
  readonly riserMax: number;
  readonly outerRadius: number;
  readonly treadAngle: number;
  readonly turn: 'left' | 'right';
  readonly columnProfile: string;
  readonly tread?: StairParams['tread'];
}

/** The winder geometry of `params`, or the named refusal (STA_INVALID_GEOMETRY / STA_GRATING_TYPE_UNKNOWN through `fail`). */
export function resolveWinder(doc: CadDocument, params: WinderParams, fail: Fail): Resolved {
  const invalid = (message: string, paths: string[] = []): CommandResult => fail('STA_INVALID_GEOMETRY', message, paths);
  const defaulted: string[] = [];
  const parts = stringerAndTread(params, fail, defaulted);
  if (!parts.ok) return parts;
  const { stringerProfile, tread } = parts.value;
  const rise = riseFor(doc, params.rise, params.riserMax, 2, invalid);
  if (!rise.ok) return rise;
  const { riserCount, riserHeight } = rise;
  const second = secondFlightTreads(riserCount, params.straightTreads, params.winders);
  if (second < 1)
    return {
      ok: false,
      result: invalid(
        `${riserCount} risers leave ${second} straight tread(s) for the second flight after ${params.straightTreads} + ${params.winders} winders: lower riserMax, straightTreads or winders`,
        ['straightTreads', 'winders'],
      ),
    };
  let width = params.width;
  if (width === undefined) {
    const basis = defaultWidthMm(params.rulesets ?? RULESET_NAMES);
    width = fromMm(doc, basis.value);
    defaulted.push(`width ${basis.value} mm (${basis.basis})`);
  }
  if (params.walklineOffset !== undefined && params.walklineOffset > width)
    return { ok: false, result: invalid(`walklineOffset ${params.walklineOffset} is wider than the stair (${width})`, ['walklineOffset']) };
  const sizes = stairSizes(doc, { stringerProfile });
  const angle = params.angle === undefined ? 0 : params.angle;
  const geometry = winderGeometry({
    start: params.start,
    angle,
    sign: params.turn === 'left' ? 1 : -1,
    width,
    going: params.going,
    riserCount,
    riserHeight,
    straightTreads: params.straightTreads,
    winders: params.winders,
    stringerWeb: sizes.stringerWeb,
    stringerDepth: sizes.stringerDepth,
  });
  const sweepDeg = 90 / params.winders;
  const winders = Array.from({ length: params.winders }, (_, index) => ({
    index: index + 1,
    angleDeg: round(sweepDeg, 4),
    ...(params.walklineOffset === undefined
      ? {}
      : { goingAtWalklineMm: round(toMm(doc, params.walklineOffset) * ((sweepDeg * Math.PI) / 180), 3) }),
  }));
  return {
    ok: true,
    value: {
      form: 'winder',
      start: params.start,
      angle,
      rise: params.rise,
      riserCount,
      riserHeight,
      width,
      turn: params.turn,
      profile: stringerProfile,
      tread,
      geometry,
      winder: {
        going: params.going,
        straightTreads: params.straightTreads,
        winders: params.winders,
        ...(params.walklineOffset === undefined ? {} : { walklineOffset: params.walklineOffset }),
      },
      defaulted,
      extra: { winders, straightTreads: params.straightTreads, secondFlightTreads: second },
      extraSummary: `${params.straightTreads} straight + ${params.winders} winder (${round(sweepDeg, 2)} deg each, turn ${params.turn}) + ${second} straight treads`,
    },
  };
}

/** The spiral geometry of `params`, or the named refusal. */
export function resolveSpiral(doc: CadDocument, params: SpiralParams, fail: Fail): Resolved {
  const invalid = (message: string, paths: string[] = []): CommandResult => fail('STA_INVALID_GEOMETRY', message, paths);
  const profile = findProfile(params.columnProfile);
  if (profile === undefined)
    return { ok: false, result: invalid(`unknown column profile '${params.columnProfile}' (list_steel_profiles)`, ['columnProfile']) };
  if (profile.family !== 'CHS')
    return {
      ok: false,
      result: invalid(`column profile ${profile.name} is a ${profile.family}: a spiral stair needs a CHS column`, ['columnProfile']),
    };
  const defaulted: string[] = [];
  const parts = stringerAndTread({ tread: params.tread }, fail, defaulted);
  if (!parts.ok) return parts;
  const innerRadius = fromMm(doc, profile.h / 2);
  if (!(params.outerRadius > innerRadius))
    return {
      ok: false,
      result: invalid(`outerRadius ${params.outerRadius} must exceed the column radius ${round(innerRadius, 4)} (${profile.name})`, [
        'outerRadius',
      ]),
    };
  const rise = riseFor(doc, params.rise, params.riserMax, 2, invalid);
  if (!rise.ok) return rise;
  const { riserCount, riserHeight } = rise;
  const angle = params.angle === undefined ? 0 : params.angle;
  const geometry = spiralGeometry({
    start: params.start,
    angle,
    sign: params.turn === 'left' ? 1 : -1,
    innerRadius,
    outerRadius: params.outerRadius,
    treadAngle: params.treadAngle,
    riserCount,
    riserHeight,
  });
  const treadDeg = (params.treadAngle * 180) / Math.PI;
  const totalDeg = treadDeg * (riserCount - 1);
  return {
    ok: true,
    value: {
      form: 'spiral',
      start: params.start,
      angle,
      rise: params.rise,
      riserCount,
      riserHeight,
      width: params.outerRadius - innerRadius,
      turn: params.turn,
      profile: profile.name,
      tread: parts.value.tread,
      geometry,
      sector: { innerRadius, outerRadius: params.outerRadius, treadAngle: params.treadAngle },
      defaulted,
      extra: {
        columnRadiusMm: round(profile.h / 2, 3),
        walkingWidthMm: round(toMm(doc, params.outerRadius - innerRadius), 3),
        treadAngleDeg: round(treadDeg, 4),
        totalTurnDeg: round(totalDeg, 4),
        risePerTurnMm: round(toMm(doc, riserHeight) * (360 / treadDeg), 3),
        outerArcMm: round(toMm(doc, params.outerRadius) * params.treadAngle, 3),
      },
      extraSummary: `column ${profile.name}, ${round(treadDeg, 2)} deg per tread, ${round(totalDeg, 1)} deg in total, turn ${params.turn}`,
    },
  };
}
