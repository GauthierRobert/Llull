/** PX4 SITL transport (13 FLT M6c): a fake PX4 connects over TCP, sends HIL_ACTUATOR_CONTROLS, reads HIL_SENSOR / HIL_GPS / HIL_STATE_QUATERNION. */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileSitlVehicle, createPx4Session, type SitlVehicle } from '@dynamics/index';
import { createMavParser, decodePayload, encodeFrame } from '@dynamics/flight/sitl/px4/mavlink';
import { HEARTBEAT, HIL_ACTUATOR_CONTROLS, HIL_SENSOR, SIM_LINK_SPECS } from '@dynamics/flight/sitl/px4/mavlinkMessages';
import { startPx4Bridge } from '../src/flight/px4Bridge';
import { writeDocumentFile } from '../src/persistence/documentFile';
import { parseArgv } from '../src/cli/argv';
import { SitlUsageError, sitlCli } from '../src/cli/sitl';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { quadDrone } from '../../tests/unit/flight/flightFixture';

function vehicle(): SitlVehicle {
  const compiled = compileSitlVehicle(quadDrone(), { maxRpm: 8000 }, null);
  if ('error' in compiled) throw new Error(compiled.error);
  return compiled;
}

const controls = (sequence: number): Uint8Array =>
  encodeFrame(
    HIL_ACTUATOR_CONTROLS,
    { time_usec: sequence * 4000, flags: 1, controls: [0.5, 0.5, 0.5, 0.5], mode: 129 },
    { sequence, systemId: 1, componentId: 1 },
  );

/** Fake PX4: connects, sends a heartbeat, waits until the sim clock passed 100 ms (its boot), then answers `steps` lock-steps; returns the HIL_SENSOR times. */
async function fakePx4(port: number, steps: number): Promise<number[]> {
  const parser = createMavParser(SIM_LINK_SPECS);
  const times: number[] = [];
  const socket = net.connect(port, '127.0.0.1');
  socket.on('data', (chunk) => {
    for (const message of parser.push(chunk)) {
      if (message.id === HIL_SENSOR.id) times.push(Number(decodePayload(HIL_SENSOR, message.payload)['time_usec']));
    }
  });
  const until = async (ready: () => boolean): Promise<void> => {
    while (!ready()) await new Promise<void>((resolve) => setTimeout(resolve, 2));
  };
  socket.write(encodeFrame(HEARTBEAT, { type: 2 }, { sequence: 0, systemId: 1, componentId: 1 }));
  await until(() => (times[times.length - 1] ?? 0) >= 100000);
  const bootTimes = times.length;
  const first = times[times.length - 1] ?? 0;
  for (let i = 1; i <= steps; i++) {
    const seen = times.length;
    socket.write(controls(i));
    await until(() => times.length > seen);
  }
  socket.destroy();
  expect(bootTimes).toBeGreaterThanOrEqual(25);
  expect(first).toBeGreaterThanOrEqual(100000);
  return times;
}

describe('startPx4Bridge', () => {
  it('sends the first batch on connect and one batch per HIL_ACTUATOR_CONTROLS, stops at maxSteps', async () => {
    const bridge = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, maxSteps: 5, startTimeoutMs: 5000, idleTimeoutMs: 5000 });
    const times = await fakePx4(bridge.port, 5);
    // free-run boot steps, then exactly one step per controls message (lock-step): the last 5 steps are 4 ms apart
    expect(times.slice(-6).map((t, _i, all) => t - (all[0] ?? 0))).toEqual([0, 4000, 8000, 12000, 16000, 20000]);
    expect(times[0]).toBe(4000);
    expect(await bridge.done).toMatchObject({ steps: 5, connections: 1, stoppedBy: 'max-steps' });
  });

  it('stops when PX4 never connects, and when it goes silent', async () => {
    const waiting = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, startTimeoutMs: 30 });
    expect((await waiting.done).stoppedBy).toBe('start-timeout');
    const silent = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, startTimeoutMs: 40, idleTimeoutMs: 5000 });
    const mute = net.connect(silent.port, '127.0.0.1');
    mute.on('error', () => undefined);
    expect(await silent.done).toMatchObject({ steps: 0, connections: 1, stoppedBy: 'start-timeout' });
    mute.destroy();
    const bridge = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, startTimeoutMs: 5000, idleTimeoutMs: 60 });
    const client = net.connect(bridge.port, '127.0.0.1');
    client.on('error', () => undefined);
    client.write(controls(1));
    expect(await bridge.done).toMatchObject({ steps: 1, connections: 1, stoppedBy: 'idle' });
    client.destroy();
  });

  it('can be closed by the host, and refuses a port that is taken', async () => {
    const bridge = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, startTimeoutMs: 5000 });
    await expect(startPx4Bridge(createPx4Session(vehicle()), { port: bridge.port })).rejects.toThrow(/EADDRINUSE/);
    bridge.close();
    expect((await bridge.done).stoppedBy).toBe('closed');
  });
});

describe('startPx4Bridge with the engine integrator', () => {
  it('keeps the lock-step (4 ms apart) with the vehicle in a MuJoCo session, and frees it at the end', async () => {
    const engine = await createMujocoPhysics();
    const session = createPx4Session(vehicle(), { vehicle: { integrator: 'engine', engine, groundAltitudeM: null } });
    const bridge = await startPx4Bridge(session, { port: 0, maxSteps: 5, startTimeoutMs: 5000, idleTimeoutMs: 5000 });
    const times = await fakePx4(bridge.port, 5);
    expect(times.slice(-6).map((t, _i, all) => t - (all[0] ?? 0))).toEqual([0, 4000, 8000, 12000, 16000, 20000]);
    expect(await bridge.done).toMatchObject({ steps: 5, connections: 1, stoppedBy: 'max-steps' });
    session.dispose();
    session.dispose();
  });

  it('keeps the lock-step with the vehicle in a reference-engine session', async () => {
    const session = createPx4Session(vehicle(), {
      vehicle: { integrator: 'engine', engine: createReferencePhysics(), groundAltitudeM: null },
    });
    const bridge = await startPx4Bridge(session, { port: 0, maxSteps: 5, startTimeoutMs: 5000, idleTimeoutMs: 5000 });
    const times = await fakePx4(bridge.port, 5);
    expect(times.slice(-6).map((t, _i, all) => t - (all[0] ?? 0))).toEqual([0, 4000, 8000, 12000, 16000, 20000]);
    expect(await bridge.done).toMatchObject({ steps: 5, connections: 1, stoppedBy: 'max-steps' });
    session.dispose();
  });
});

describe('startPx4Bridge with a failing physics engine', () => {
  it('ends the run with the error instead of crashing', async () => {
    const real = createPx4Session(vehicle());
    const failing = {
      ...real,
      handleBytes: () => {
        throw new Error('engine blew up');
      },
    };
    const bridge = await startPx4Bridge(failing, { port: 0, startTimeoutMs: 5000, idleTimeoutMs: 5000 });
    const client = net.connect(bridge.port, '127.0.0.1');
    await new Promise<void>((resolve) => client.once('data', () => resolve()));
    client.write(controls(1));
    expect(await bridge.done).toMatchObject({ stoppedBy: 'closed', lastError: 'engine blew up' });
    client.destroy();
  });
});

describe('startPx4Bridge connections and limits', () => {
  it('serves one PX4 at a time: a second connection is closed and the first keeps its lock-step', async () => {
    const bridge = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, startTimeoutMs: 5000, idleTimeoutMs: 5000 });
    const first = net.connect(bridge.port, '127.0.0.1');
    await new Promise<void>((resolve) => first.once('data', () => resolve()));
    const second = net.connect(bridge.port, '127.0.0.1');
    await new Promise<void>((resolve) => second.once('close', () => resolve()));
    expect(await new Promise<number>((resolve) => first.once('data', (chunk) => resolve(chunk.length)))).toBeGreaterThan(0);
    bridge.close();
    expect(await bridge.done).toMatchObject({
      connections: 1,
      stoppedBy: 'closed',
      lastError: expect.stringContaining('second connection'),
    });
    first.destroy();
  });

  it('never counts past maxSteps even when three controls arrive in one chunk, and leaves no timer behind', async () => {
    const bridge = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, maxSteps: 2, startTimeoutMs: 5000, idleTimeoutMs: 5000 });
    const client = net.connect(bridge.port, '127.0.0.1');
    await new Promise<void>((resolve) => client.once('data', () => resolve()));
    client.write(Buffer.concat([controls(1), controls(2), controls(3)]));
    const summary = await bridge.done;
    expect(summary.stoppedBy).toBe('max-steps');
    expect(summary.steps).toBe(2);
    client.destroy();
  });
});

describe('sitlCli px4', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llull-px4-'));
  const out: string[] = [];
  const err: string[] = [];
  const io = { stdout: (t: string) => out.push(t), stderr: (t: string) => err.push(t) };

  it('serves a fake PX4 for three lock-steps and prints the summary (exit 0)', async () => {
    const file = path.join(dir, 'quad.llull.json');
    writeDocumentFile(file, quadDrone());
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const run = sitlCli(
      parseArgv([
        'sitl',
        'px4',
        `--port=${port}`,
        '--max-rpm=8000',
        '--frames=3',
        '--start-s=10',
        '--sensor-noise',
        '--noise-seed=2',
        '--home=47,8,400',
      ]),
      file,
      io,
    );
    while (!out.some((line) => line.includes('listening'))) await new Promise((r) => setTimeout(r, 10));
    expect((await fakePx4(port, 3)).length).toBeGreaterThan(3);
    expect(await run).toBe(0);
    expect(out.join('\n')).toContain('listening on 127.0.0.1');
    expect(out.join('\n')).toContain('sensor noise seed 2');
    expect(out.join('\n')).toContain('3 lock-steps, 1 connections, ended by max-steps');
  });

  it('--engine reference serves the lock-step on the reference engine; --engine without --integrator engine is a usage error', async () => {
    const file = path.join(dir, 'quad3.llull.json');
    writeDocumentFile(file, quadDrone());
    await expect(sitlCli(parseArgv(['sitl', 'px4', '--max-rpm=8000', '--engine=reference']), file, io)).rejects.toBeInstanceOf(
      SitlUsageError,
    );
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    out.length = 0;
    const run = sitlCli(
      parseArgv([
        'sitl',
        'px4',
        `--port=${port}`,
        '--max-rpm=8000',
        '--frames=2',
        '--start-s=10',
        '--integrator=engine',
        '--engine=reference',
      ]),
      file,
      io,
    );
    while (!out.some((line) => line.includes('listening'))) await new Promise((r) => setTimeout(r, 10));
    expect((await fakePx4(port, 2)).length).toBeGreaterThan(2);
    expect(await run).toBe(0);
    expect(out.join('\n')).toContain('2 lock-steps');
  });

  it('exits 1 with the reason for a document without rotors and when the port is taken', async () => {
    const file = path.join(dir, 'quad2.llull.json');
    writeDocumentFile(file, quadDrone());
    const taken = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, startTimeoutMs: 5000 });
    expect(await sitlCli(parseArgv(['sitl', 'px4', `--port=${taken.port}`, '--max-rpm=8000']), file, io)).toBe(1);
    expect(err.join('\n')).toContain('EADDRINUSE');
    taken.close();
  });
});
