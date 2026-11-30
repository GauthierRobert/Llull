/** A `simulate_motion` result (detail "drives") of one datasheet motor, hand-written: the shape the Drives panel reads. */
export function driveRunFixture(): Record<string, unknown> {
  return {
    warnings: [],
    drives: {
      m1: {
        joint: 'j1',
        mode: 'voltage',
        profile: null,
        gearRatio: 10,
        peak: { currentA: 3, voltageV: 24, jointTorqueNm: 0.5, shaftSpeedRpm: 3000, electricalPowerW: 70 },
        final: { currentA: 1, voltageV: 24, jointTorqueNm: 0.3, shaftSpeedRpm: 3000 },
        rms: { currentA: 2, jointTorqueNm: 0.4 },
        limitedSamples: 0,
        verified: true,
        sourceGrade: 'A',
        series: {
          times: [0, 0.1, 0.2, 0.3],
          voltageV: [0, 24, 24, 24],
          currentA: [0, 3, 2, 1],
          shaftTorqueNm: [0, 0.06, 0.05, 0.04],
          jointTorqueNm: [0, -0.5, 0.4, 0.3],
          shaftSpeedRpm: [0, 1000, 2000, 3000],
          electricalPowerW: [0, 72, 48, 24],
          mechanicalPowerW: [0, 6, 10, 12],
          limited: [0, 0, 0, 0],
          windingC: [25, 26, 28, 31],
        },
        limits: { continuousTorqueNm: 0.8, peakTorqueNm: 2, windingMaxC: 155, ambientC: 25 },
      },
    },
  };
}
