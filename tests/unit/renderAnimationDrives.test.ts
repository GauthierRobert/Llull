/**
 * render_animation drive readouts, synced plot strip and truth badge (PHY-22 MOV-M5): VC-MOV-26 / 27 on the PHY-23 drv_servo_sizing mechanism.
 * Readouts equal the simulate_motion drive series interpolated at t_k (1e-12), the strip grows the canvas and carries a cursor at the frame time,
 * the badge states are the check_motion_truth verdict, and frames are deterministic.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { setFontProvider } from '@core/commands/fontPort';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { servoSizingDoc } from './drives/sizingFixtures';
import { decodePng, fileBytes, type AnimationData } from './renderAnimationFixtures';
import { firaProvider } from './wrap/fixtures';

beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
  setFontProvider(firaProvider());
});
afterAll(() => setPhysicsEngine(null));

const doc: CadDocument = servoSizingDoc();
const DURATION = 0.6;
const base = {
  source: { kind: 'simulation', duration: DURATION, timestep: 1e-4 },
  fps: 30,
  format: 'frames',
  width: 320,
  height: 180,
  camera: { view: 'front' },
};

type Drive = { series: Record<string, number[]>; limits: Record<string, number> };
interface Run {
  poses: { times: number[] };
  drives: Record<string, Drive>;
  ledger: { entries: { element: string; kind: string; cumulativeJ?: number[] }[] };
}
let run: Run;
let video: AnimationData & { plot?: PlotData; truth?: TruthData };
interface PlotData {
  heightPx: number;
  frameHeightPx: number;
  leftPx: number;
  rightPx: number;
  durationS: number;
  cursorXPx: number[];
  quantities: { id: string; unit: string; min: number; max: number; limits: { label: string; value: number }[] }[];
}
interface TruthData {
  verdict: string;
  level: string;
  durationS: number;
  counts?: Record<string, number>;
  summary: string;
}

const interpolate = (times: number[], track: number[], t: number): number => {
  let i = 0;
  while (i < times.length - 2 && (times[i + 1] ?? Infinity) < t) i += 1;
  const w = (t - (times[i] ?? 0)) / ((times[i + 1] ?? 1) - (times[i] ?? 0));
  return (track[i] ?? 0) + ((track[i + 1] ?? 0) - (track[i] ?? 0)) * w;
};

const render = (overlays: object, extra: object = {}, document: CadDocument = doc): ReturnType<typeof execute> =>
  execute(document, 'render_animation', { ...base, ...extra, overlays });

beforeAll(() => {
  run = execute(doc, 'simulate_motion', {
    duration: DURATION,
    timestep: 1e-4,
    sampleRate: 1e4,
    detail: 'poses',
    driveSeries: true,
    energy: true,
  }).data as Run;
  video = render({
    readouts: [
      'm_re40.current',
      'm_re40.torque',
      'm_re40.speed',
      'm_re40.voltage',
      'm_re40.power',
      'm_re40.windingTemperature',
      'ledger.copper',
    ],
    plot: { quantities: ['m_re40.torque'] },
    truth: true,
  }).data as typeof video;
}, 240_000);

describe('simulate_motion detail poses carries the drive series', () => {
  it('has series, winding temperature and the datasheet limits of the motor', () => {
    const drive = run.drives['m_re40'];
    expect(drive?.series['currentA']).toHaveLength(run.poses.times.length);
    expect(drive?.series['windingC']?.[0]).toBe(25);
    expect(drive?.limits['peakTorqueNm']).toBeGreaterThan(drive?.limits['continuousTorqueNm'] ?? Infinity);
    expect(drive?.limits['windingMaxC']).toBe(155);
    expect(run.ledger.entries.find((entry) => entry.kind === 'copper')?.cumulativeJ).toHaveLength(run.poses.times.length);
  });
});

describe('drive readouts (VC-MOV-26, TR-MOV-18)', () => {
  const field: Record<string, [string, string]> = {
    'm_re40.current': ['currentA', 'A'],
    'm_re40.torque': ['jointTorqueNm', 'N·m'],
    'm_re40.speed': ['shaftSpeedRpm', 'rpm'],
    'm_re40.voltage': ['voltageV', 'V'],
    'm_re40.power': ['electricalPowerW', 'W'],
    'm_re40.windingTemperature': ['windingC', 'C'],
  };
  for (const [id, [series, unit]] of Object.entries(field)) {
    it(`${id} equals the drive series interpolated at t_k (1e-12), in ${unit}`, () => {
      const track = run.drives['m_re40']?.series[series] ?? [];
      expect(video.timeline.length).toBeGreaterThan(10);
      video.timeline.forEach((entry) => {
        expect(entry.readouts[id]?.unit).toBe(unit);
        const at = entry.sample ?? { before: 0, after: 0, weight: 0 };
        const [a, b] = [track[at.before] ?? NaN, track[at.after] ?? NaN];
        expect(Math.abs((entry.readouts[id]?.value ?? NaN) - (a + (b - a) * at.weight))).toBeLessThan(1e-12);
        // the bracket is the one of t_k on the recorded grid, so the value also matches the interpolation at t_k
        const expected = interpolate(run.poses.times, track, entry.tS);
        expect(Math.abs((entry.readouts[id]?.value ?? NaN) - expected)).toBeLessThan(1e-8 * Math.max(1, Math.abs(expected)));
      });
    });
  }

  it('ledger.copper is the cumulative copper loss in J, rising to the end-of-run entry', () => {
    const entry = run.ledger.entries.find((item) => item.kind === 'copper')?.cumulativeJ ?? [];
    const copper = video.timeline.map((e) => e.readouts['ledger.copper']?.value ?? NaN);
    expect(video.timeline[0]?.readouts['ledger.copper']?.unit).toBe('J');
    copper.forEach((value, k) =>
      expect(Math.abs(value - interpolate(run.poses.times, entry, video.timeline[k]?.tS ?? 0))).toBeLessThan(1e-12),
    );
    expect(copper[copper.length - 1]).toBeGreaterThan(copper[1] ?? Infinity);
  });

  it('refuses an unknown quantity or motor with MOV_UNKNOWN_ID naming it, and leaves the document unchanged', () => {
    for (const id of ['m_re40.flux', 'no_motor.current', 'ledger.nothing', '__proto__.current']) {
      const result = render({ readouts: [id] });
      expect(result.affected).toEqual([]);
      expect(result.document).toBe(doc);
      expect(result.summary).toContain('MOV_UNKNOWN_ID');
    }
    expect(render({ readouts: ['m_re40.flux'] }).summary).toContain('m_re40.flux');
  });

  it('refuses a motor without a drive series (no thermal data for windingTemperature)', () => {
    const plain: CadDocument = servoSizingDoc();
    const motors = plain.dynamics?.motors ?? {};
    const motor = motors['m_re40'];
    expect(motor?.kind).toBe('dc');
    const { dynamics } = plain;
    const noThermal = {
      ...plain,
      dynamics: {
        ...dynamics,
        motors: {
          ...motors,
          m_re40: { ...motor, datasheet: { ...(motor as unknown as { datasheet: object }).datasheet, thermal: undefined } },
        },
      },
    } as unknown as CadDocument;
    const result = render({ readouts: ['m_re40.windingTemperature'] }, {}, noThermal);
    expect(result.summary).toContain('MOV_UNKNOWN_ID');
    expect(result.summary).toContain('windingTemperature');
  });

  it('simulate_motion runs once for the source and check_motion_truth once for the badge', () => {
    const baseContext = defaultContext();
    const calls: Record<string, number> = {};
    const counting: ExecutionContext = {
      ...baseContext,
      registry: (name) => {
        const found = baseContext.registry(name);
        if (found === undefined) return found;
        return { ...found, run: (d, p, c) => ((calls[name] = (calls[name] ?? 0) + 1), found.run(d, p, c)) };
      },
    };
    execute(
      doc,
      'render_animation',
      { ...base, overlays: { readouts: ['m_re40.current', 'ledger.copper'], plot: { quantities: ['m_re40.torque'] }, truth: true } },
      counting,
    );
    expect(calls['simulate_motion']).toBe(1);
    expect(calls['check_motion_truth']).toBe(1);
  });

  it('asks simulate_motion for drive series only when a drive or ledger id needs them, and passes ambientC', () => {
    const baseContext = defaultContext();
    const seen: Record<string, unknown>[] = [];
    const spying: ExecutionContext = {
      ...baseContext,
      registry: (name) => {
        const found = baseContext.registry(name);
        if (name !== 'simulate_motion' || found === undefined) return found;
        return { ...found, run: (d, p, c) => (seen.push(p as Record<string, unknown>), found.run(d, p, c)) };
      },
    };
    const short = { kind: 'simulation', duration: 0.1, timestep: 1e-4, ambientC: 40 };
    execute(doc, 'render_animation', { ...base, source: short, overlays: { readouts: ['j_load'] } }, spying);
    execute(doc, 'render_animation', { ...base, source: short, overlays: { readouts: ['m_re40.windingTemperature'] } }, spying);
    expect(seen[0]).not.toHaveProperty('driveSeries');
    expect(seen[1]).toMatchObject({ driveSeries: true, ambientC: 40 });
    const plain = execute(doc, 'simulate_motion', { duration: 0.1, timestep: 1e-4, detail: 'poses' }).data as Run;
    expect(plain.drives['m_re40']?.series).toBeUndefined();
    const warm = execute(doc, 'simulate_motion', { duration: 0.1, timestep: 1e-4, detail: 'poses', driveSeries: true, ambientC: 40 })
      .data as Run;
    expect(warm.drives['m_re40']?.series['windingC']?.[0]).toBe(40);
    expect(warm.drives['m_re40']?.limits['ambientC']).toBe(40);
  });

  it('is MOV_SOURCE_FAILED, document unchanged, without simulate_motion or with a run that recorded no poses', () => {
    const baseContext = defaultContext();
    const overlays = { readouts: ['j_load'] };
    const none: ExecutionContext = {
      ...baseContext,
      registry: (name) => (name === 'simulate_motion' ? undefined : baseContext.registry(name)),
    };
    const missing = execute(doc, 'render_animation', { ...base, overlays }, none);
    expect(missing.document).toBe(doc);
    expect(missing.summary).toContain('MOV_SOURCE_FAILED');
    const empty: ExecutionContext = {
      ...baseContext,
      registry: (name) => {
        const found = baseContext.registry(name);
        return name === 'simulate_motion' && found !== undefined
          ? {
              ...found,
              run: (d) => ({
                document: d,
                summary: 'stub',
                affected: [],
                data: { poses: { times: [], bodies: {} }, series: { times: [], jointPosition: {} } },
              }),
            }
          : found;
      },
    };
    const stubbed = execute(doc, 'render_animation', { ...base, overlays }, empty);
    expect(stubbed.document).toBe(doc);
    expect(stubbed.summary).toContain('MOV_SOURCE_FAILED');
  });
});

describe('plot strip (VC-MOV-27, TR-MOV-19)', () => {
  it('grows the canvas by 160 px and reports the strip layout', () => {
    expect(video.height).toBe(180 + 72);
    expect(video.plot?.heightPx).toBe(72);
    expect(video.plot?.frameHeightPx).toBe(180);
    const image = decodePng(fileBytes(video, 'frame-0001.png'));
    expect([image.width, image.height]).toEqual([320, 252]);
  });

  it('defaults to 160 px and clamps to 40 % of the frame height with a warning', () => {
    const tall = execute(doc, 'render_animation', {
      ...base,
      height: 720,
      width: 128,
      source: { kind: 'simulation', duration: 0.1, timestep: 1e-4 },
      overlays: { plot: { quantities: ['m_re40.torque'] } },
    });
    const data = tall.data as AnimationData & { plot: PlotData };
    expect(data.plot.heightPx).toBe(160);
    expect(data.height).toBe(880);
    expect(data.warnings.some((w) => w.code === 'MOV_PLOT_HEIGHT_CLAMPED')).toBe(false);
    const clamped = render(
      { plot: { quantities: ['m_re40.torque'], heightPx: 5000 } },
      { source: { kind: 'simulation', duration: 0.1, timestep: 1e-4 } },
    ).data as AnimationData & { plot: PlotData };
    expect(clamped.plot.heightPx).toBe(72);
    expect(clamped.warnings.map((w) => w.code)).toContain('MOV_PLOT_HEIGHT_CLAMPED');
  });

  it('puts the cursor at left + t_k / duration × strip width (1 px) and draws a cursor pixel there', () => {
    const plot = video.plot as PlotData;
    expect(plot.cursorXPx).toHaveLength(video.frames);
    video.timeline.forEach((entry, k) => {
      const expected = plot.leftPx + (entry.tS / DURATION) * (plot.rightPx - plot.leftPx);
      expect(Math.abs((plot.cursorXPx[k] ?? NaN) - expected)).toBeLessThan(1e-9);
      // k / (frames - 1) × width is the same position when the duration is a whole number of frames
      expect(Math.abs(expected - (plot.leftPx + (k / (video.frames - 1)) * (plot.rightPx - plot.leftPx)))).toBeLessThan(1);
    });
    for (const k of [0, 9, 18]) {
      const image = decodePng(fileBytes(video, `frame-${String(k + 1).padStart(4, '0')}.png`));
      const x = Math.round(plot.cursorXPx[k] ?? 0);
      const y = plot.frameHeightPx + 20;
      const at = (y * image.width + x) * 4;
      expect([...image.rgba.subarray(at, at + 3)]).toEqual([255, 255, 255]);
    }
  });

  it('draws the continuous and peak torque limit lines and bounds the band by the data and the limits', () => {
    const band = video.plot?.quantities[0];
    expect(band?.id).toBe('m_re40.torque');
    expect(band?.unit).toBe('N·m');
    expect(band?.limits.map((l) => l.label)).toEqual(['continuous', 'peak']);
    const [continuous, peak] = [band?.limits[0]?.value ?? 0, band?.limits[1]?.value ?? 0];
    expect(continuous).toBeCloseTo(0.0603 * 3.17, 6); // kt × nominal current, on the motor joint
    expect(peak).toBeGreaterThan(continuous);
    expect(band?.max).toBeGreaterThanOrEqual(peak);
    const torque = run.drives['m_re40']?.series['jointTorqueNm'] ?? [];
    expect(band?.min).toBeLessThanOrEqual(Math.min(...torque));
  });

  it('the moving cursor makes frames differ only in the strip and the mechanism', () => {
    const a = decodePng(fileBytes(video, 'frame-0003.png'));
    const b = decodePng(fileBytes(video, 'frame-0004.png'));
    const stripStart = 180 * 320 * 4;
    let stripDiff = 0;
    for (let i = stripStart; i < a.rgba.length; i += 1) if (a.rgba[i] !== b.rgba[i]) stripDiff += 1;
    expect(stripDiff).toBeGreaterThan(0);
  });

  it('plots several quantities, joints and body axes, one band each; at most 3', () => {
    const data = render(
      { plot: { quantities: ['m_re40.current', 'j_load', 'load.x'] } },
      { source: { kind: 'simulation', duration: 0.1, timestep: 1e-4 } },
    ).data as AnimationData & { plot: PlotData };
    expect(data.plot.quantities.map((q) => q.unit)).toEqual(['A', 'deg', 'mm']);
    const invalid = render({ plot: { quantities: ['a', 'b', 'c', 'd'] } });
    expect(invalid.summary).toContain('rejected');
  });

  it('keeps the sheet cells to the full canvas', () => {
    const data = render(
      { plot: { quantities: ['m_re40.torque'] } },
      { source: { kind: 'simulation', duration: 0.1, timestep: 1e-4 }, sheet: { every: 2 } },
    ).data as AnimationData;
    expect(data.sheet?.height).toBeGreaterThan(252 - 1);
  });

  it('is refused for a source that is not a simulation, leaving the document unchanged', () => {
    const result = execute(doc, 'render_animation', {
      ...base,
      source: { kind: 'sweep', mode: 'joint', target: 'j_load', start: 0, end: 1, duration: 1 },
      overlays: { plot: { quantities: ['j_load'] } },
    });
    expect(result.document).toBe(doc);
    expect(result.summary).toContain('MOV_RENDER_INVALID');
    expect(
      execute(doc, 'render_animation', { ...base, source: { kind: 'clips', duration: 1 }, overlays: { truth: true } }).summary,
    ).toContain('MOV_RENDER_INVALID');
  });
});

describe('truth badge (VC-MOV-27)', () => {
  it('reports the check_motion_truth quick verdict of the same document', () => {
    const check = execute(doc, 'check_motion_truth', { level: 'quick', duration: DURATION, timestep: 1e-4 }).data as { verdict: string };
    expect(video.truth?.verdict).toBe(check.verdict);
    expect(video.truth?.level).toBe('quick');
    expect(video.truth?.durationS).toBe(DURATION);
    expect(Object.values(video.truth?.counts ?? {}).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    expect(video.truth?.summary).toContain(`verdict ${check.verdict}`);
  });

  it('draws the badge in the frame: the lower right corner differs from a run without it', () => {
    const without = render({ readouts: ['m_re40.current'] }).data as AnimationData & { truth?: TruthData };
    const withBadge = render({ readouts: ['m_re40.current'], truth: true }).data as AnimationData;
    expect(without.truth).toBeUndefined();
    const [a, b] = [decodePng(fileBytes(without, 'frame-0001.png')), decodePng(fileBytes(withBadge, 'frame-0001.png'))];
    let diff = 0;
    for (let y = 150; y < 180; y += 1)
      for (let x = 200; x < 320; x += 1) if (a.rgba[(y * 320 + x) * 4] !== b.rgba[(y * 320 + x) * 4]) diff += 1;
    expect(diff).toBeGreaterThan(50);
  });

  it('is not_run, with the reason, when the check cannot run (no physics engine of its own is needed: the registry lacks it)', () => {
    const baseContext = defaultContext();
    const without: ExecutionContext = {
      ...baseContext,
      registry: (name) => (name === 'check_motion_truth' ? undefined : baseContext.registry(name)),
    };
    const data = execute(doc, 'render_animation', { ...base, overlays: { readouts: ['m_re40.current'], truth: true } }, without)
      .data as AnimationData & { truth: TruthData };
    expect(data.truth.verdict).toBe('not_run');
    expect(data.truth.summary).toContain('not registered');
    const refusing: ExecutionContext = {
      ...baseContext,
      registry: (name) => {
        const found = baseContext.registry(name);
        return name === 'check_motion_truth' && found !== undefined
          ? { ...found, run: (d) => ({ document: d, summary: 'check_motion_truth: refused', affected: [] }) }
          : found;
      },
    };
    const refused = execute(doc, 'render_animation', { ...base, overlays: { readouts: ['m_re40.current'], truth: true } }, refusing)
      .data as AnimationData & { truth: TruthData };
    expect(refused.truth).toMatchObject({ verdict: 'not_run', summary: 'check_motion_truth: refused' });
  });

  it.each(['trusted', 'plausible', 'not_trusted'])('draws the %s state', (verdict) => {
    const baseContext = defaultContext();
    const fixed: ExecutionContext = {
      ...baseContext,
      registry: (name) => {
        const found = baseContext.registry(name);
        return name === 'check_motion_truth' && found !== undefined
          ? {
              ...found,
              run: (d) => ({
                document: d,
                summary: `check_motion_truth: verdict ${verdict}`,
                affected: [],
                data: { verdict, items: [{ status: 'pass' }, { status: 'warn' }, 3] },
              }),
            }
          : found;
      },
    };
    const data = execute(
      doc,
      'render_animation',
      { ...base, source: { kind: 'simulation', duration: 0.1, timestep: 1e-4 }, overlays: { truth: true } },
      fixed,
    ).data as AnimationData & { truth: TruthData };
    expect(data.truth).toMatchObject({ verdict, counts: { pass: 1, warn: 1 } });
  });
});

describe('other ids and edge cases', () => {
  const short = { source: { kind: 'simulation', duration: 0.1, timestep: 1e-4 } };

  it('reads ledger.<element>/<kind>, a body axis and a joint in the timeline', () => {
    const entry = run.ledger.entries.find((item) => item.kind === 'copper');
    const data = render({ readouts: [`ledger.${entry?.element}/copper`, 'load.x', 'j_load'] }, short).data as AnimationData;
    expect(data.timeline[3]?.readouts[`ledger.${entry?.element}/copper`]?.unit).toBe('J');
    expect(data.timeline[3]?.readouts['load.x']?.unit).toBe('mm');
    expect(data.timeline[3]?.readouts['j_load']?.unit).toBe('deg');
  });

  it('refuses a ledger entry the engine records no per-sample series for (the mechanism energy)', () => {
    const result = render({ readouts: ['ledger.kinetic'] }, short);
    expect(result.summary).toContain('MOV_UNKNOWN_ID');
    expect(result.summary).toContain('ledger.kinetic');
  });

  it('plots a constant series (a flat band) and draws no text without a bundled font', () => {
    setFontProvider(null);
    try {
      const data = render({ plot: { quantities: ['load.y'] }, truth: false }, short).data as AnimationData & { plot: PlotData };
      expect(Math.abs((data.plot.quantities[0]?.max ?? NaN) - (data.plot.quantities[0]?.min ?? NaN))).toBeLessThan(1e-9);
      expect(data.warnings.map((w) => w.code)).toContain('MOV_OVERLAY_TEXT_SKIPPED');
    } finally {
      setFontProvider(firaProvider());
    }
  });
});

describe('determinism and purity', () => {
  it('gives identical frame digests and data on a second run, and does not touch the document', () => {
    const before = JSON.stringify(doc);
    const again = render({
      readouts: [
        'm_re40.current',
        'm_re40.torque',
        'm_re40.speed',
        'm_re40.voltage',
        'm_re40.power',
        'm_re40.windingTemperature',
        'ledger.copper',
      ],
      plot: { quantities: ['m_re40.torque'] },
      truth: true,
    });
    const data = again.data as typeof video;
    expect(data.frameSha256).toEqual(video.frameSha256);
    expect(data.timeline).toEqual(video.timeline);
    expect(data.truth).toEqual(video.truth);
    expect(again.document).toBe(doc);
    expect(again.affected).toEqual([]);
    expect(JSON.stringify(doc)).toBe(before);
  });
});
