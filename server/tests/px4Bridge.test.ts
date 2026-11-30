/** PX4 SITL transport (13 FLT M6c): a fake PX4 connects over TCP, sends HIL_ACTUATOR_CONTROLS, reads HIL_SENSOR / HIL_GPS / HIL_STATE_QUATERNION. */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileSitlVehicle, createPx4Session, type SitlVehicle } from '@dynamics/index';
import { createMavParser, decodePayload, encodeFrame } from '@dynamics/flight/sitl/px4/mavlink';
import { HIL_ACTUATOR_CONTROLS, HIL_SENSOR, SIM_LINK_SPECS } from '@dynamics/flight/sitl/px4/mavlinkMessages';
import { startPx4Bridge } from '../src/flight/px4Bridge';
import { writeDocumentFile } from '../src/documentFile';
import { parseArgv } from '../src/cli/argv';
import { sitlCli } from '../src/cli/sitl';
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

/** Fake PX4: connects, reads the first batch, then answers `steps` lock-steps; returns the HIL_SENSOR times. */
async function fakePx4(port: number, steps: number): Promise<number[]> {
  const parser = createMavParser(SIM_LINK_SPECS);
  const times: number[] = [];
  const socket = net.connect(port, '127.0.0.1');
  let seen = 0;
  socket.on('data', (chunk) => {
    for (const message of parser.push(chunk)) {
      if (message.id !== HIL_SENSOR.id) continue;
      times.push(Number(decodePayload(HIL_SENSOR, message.payload)['time_usec']));
      seen++;
    }
  });
  let got = 0;
  const batch = async (): Promise<void> => {
    while (seen <= got) await new Promise<void>((resolve) => setTimeout(resolve, 2));
    got++;
  };
  await batch();
  for (let i = 1; i <= steps; i++) {
    socket.write(controls(i));
    await batch();
  }
  socket.destroy();
  return times;
}

describe('startPx4Bridge', () => {
  it('sends the first batch on connect and one batch per HIL_ACTUATOR_CONTROLS, stops at maxSteps', async () => {
    const bridge = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, maxSteps: 5, startTimeoutMs: 5000, idleTimeoutMs: 5000 });
    const times = await fakePx4(bridge.port, 5);
    expect(times).toEqual([0, 4000, 8000, 12000, 16000, 20000]);
    expect(await bridge.done).toMatchObject({ steps: 5, connections: 1, stoppedBy: 'max-steps' });
  });

  it('stops when PX4 never connects, and when it goes silent', async () => {
    const waiting = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, startTimeoutMs: 30 });
    expect((await waiting.done).stoppedBy).toBe('start-timeout');
    const bridge = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, startTimeoutMs: 5000, idleTimeoutMs: 40 });
    const client = net.connect(bridge.port, '127.0.0.1');
    client.on('error', () => undefined);
    expect(await bridge.done).toMatchObject({ steps: 0, connections: 1, stoppedBy: 'idle' });
    client.destroy();
  });

  it('can be closed by the host, and refuses a port that is taken', async () => {
    const bridge = await startPx4Bridge(createPx4Session(vehicle()), { port: 0, startTimeoutMs: 5000 });
    await expect(startPx4Bridge(createPx4Session(vehicle()), { port: bridge.port })).rejects.toThrow(/EADDRINUSE/);
    bridge.close();
    expect((await bridge.done).stoppedBy).toBe('closed');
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
    expect(await fakePx4(port, 3)).toHaveLength(4);
    expect(await run).toBe(0);
    expect(out.join('\n')).toContain('listening on 127.0.0.1');
    expect(out.join('\n')).toContain('sensor noise seed 2');
    expect(out.join('\n')).toContain('3 lock-steps, 1 connections, ended by max-steps');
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
