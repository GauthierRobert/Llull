/** The ArduPilot JSON SITL transport: a fake ArduPilot over UDP loopback sends servo packets and reads the JSON replies. */
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileSitlVehicle, createSitlSession, hoverPwm } from '@dynamics/index';
import { encodeServoPacket } from '@dynamics/flight/sitl/ardupilotWire';
import { startSitlBridge } from '../src/flight/sitlBridge';
import type { CadDocument } from '@core/model/types';
import { writeDocumentFile } from '../src/persistence/documentFile';
import { parseArgv } from '../src/cli/argv';
import { SitlUsageError, sitlCli } from '../src/cli/sitl';
import { execute } from '@core/commands/registry';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { airframe, quadDrone } from '../../tests/unit/flight/flightFixture';

function exchange(client: dgram.Socket, port: number, packet: Uint8Array): Promise<string> {
  return new Promise((resolve) => {
    client.once('message', (message) => resolve(message.toString()));
    client.send(packet, port, '127.0.0.1');
  });
}

describe('startSitlBridge', () => {
  it('answers each servo packet with a JSON state (frame lock-step), refuses garbage, stops at maxFrames', async () => {
    const vehicle = compileSitlVehicle(quadDrone(), { maxRpm: 8000 }, null);
    if ('error' in vehicle) throw new Error(vehicle.error);
    const bridge = await startSitlBridge(createSitlSession(vehicle, { groundAltitudeM: null }), {
      port: 0,
      maxFrames: 20,
      startTimeoutMs: 5000,
    });
    const client = dgram.createSocket('udp4');
    const pwm = hoverPwm(vehicle) ?? [];
    const times: number[] = [];
    client.send(new Uint8Array(3), bridge.port, '127.0.0.1');
    for (let i = 0; i < 20; i++) {
      const text = await exchange(client, bridge.port, encodeServoPacket({ frameRate: 400, frameCount: i, pwm }));
      expect(text.startsWith('\n') && text.endsWith('}\n')).toBe(true);
      const reply = JSON.parse(text) as { timestamp: number; imu: { accel_body: number[] } };
      expect(reply.imu.accel_body[2]).toBeCloseTo(-9.80665, 1);
      times.push(reply.timestamp);
    }
    client.close();
    expect(times.every((t, i) => i === 0 || t > (times[i - 1] ?? 0))).toBe(true);
    const summary = await bridge.done;
    expect(summary).toMatchObject({ frames: 20, refused: 1, stoppedBy: 'max-frames' });
  });

  it('stops when ArduPilot never connects', async () => {
    const vehicle = compileSitlVehicle(quadDrone(), { maxRpm: 8000 }, null);
    if ('error' in vehicle) throw new Error(vehicle.error);
    const bridge = await startSitlBridge(createSitlSession(vehicle), { port: 0, startTimeoutMs: 30 });
    expect((await bridge.done).stoppedBy).toBe('start-timeout');
  });
});

describe('startSitlBridge with the engine integrator', () => {
  it('answers ArduPilot frames from a stepped MuJoCo session, like the local RK4 at hover', async () => {
    const vehicle = compileSitlVehicle(quadDrone(), { maxRpm: 8000 }, null);
    if ('error' in vehicle) throw new Error(vehicle.error);
    const engine = await createMujocoPhysics();
    const session = createSitlSession(vehicle, { groundAltitudeM: null, integrator: 'engine', engine });
    const bridge = await startSitlBridge(session, { port: 0, maxFrames: 20, startTimeoutMs: 5000 });
    const client = dgram.createSocket('udp4');
    const pwm = hoverPwm(vehicle) ?? [];
    let last = '';
    for (let i = 0; i < 20; i++) last = await exchange(client, bridge.port, encodeServoPacket({ frameRate: 400, frameCount: i, pwm }));
    client.close();
    const reply = JSON.parse(last) as { timestamp: number; position: number[]; imu: { accel_body: number[] } };
    expect(reply.timestamp).toBeCloseTo(0.05, 9);
    const local = createSitlSession(vehicle, { groundAltitudeM: null });
    const wirePwm = pwm.map(Math.round); // the servo packet carries whole microseconds
    let expected = local.advance(0.0025, wirePwm);
    for (let i = 1; i < 20; i++) expected = local.advance(0.0025, wirePwm);
    expect(Math.abs((reply.position[2] ?? 1) - (expected.position[2] ?? 0))).toBeLessThan(1e-9);
    expect(reply.imu.accel_body[2]).toBeCloseTo(-9.80665, 1);
    expect(await bridge.done).toMatchObject({ frames: 20, stoppedBy: 'max-frames' });
    session.dispose();
  });

  it('answers ArduPilot frames from a stepped reference-engine session (the free body), like the local RK4 at hover', async () => {
    const vehicle = compileSitlVehicle(quadDrone(), { maxRpm: 8000 }, null);
    if ('error' in vehicle) throw new Error(vehicle.error);
    const session = createSitlSession(vehicle, { groundAltitudeM: null, integrator: 'engine', engine: createReferencePhysics() });
    const bridge = await startSitlBridge(session, { port: 0, maxFrames: 20, startTimeoutMs: 5000 });
    const client = dgram.createSocket('udp4');
    const pwm = (hoverPwm(vehicle) ?? []).map(Math.round);
    let last = '';
    for (let i = 0; i < 20; i++) last = await exchange(client, bridge.port, encodeServoPacket({ frameRate: 400, frameCount: i, pwm }));
    client.close();
    const reply = JSON.parse(last) as { timestamp: number; position: number[]; imu: { accel_body: number[] } };
    const local = createSitlSession(vehicle, { groundAltitudeM: null });
    let expected = local.advance(0.0025, pwm);
    for (let i = 1; i < 20; i++) expected = local.advance(0.0025, pwm);
    expect(reply.timestamp).toBeCloseTo(0.05, 9);
    expect(Math.abs((reply.position[2] ?? 1) - (expected.position[2] ?? 0))).toBeLessThan(1e-9);
    expect(reply.imu.accel_body[2]).toBeCloseTo(-9.80665, 1);
    expect(await bridge.done).toMatchObject({ frames: 20, stoppedBy: 'max-frames' });
    session.dispose();
  });

  it('the CLI flag --integrator engine runs the bridge, and a bad value is a usage error', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llull-sitl-engine-'));
    const file = path.join(dir, 'quad.llull.json');
    writeDocumentFile(file, quadDrone());
    const out: string[] = [];
    const io = { stdout: (t: string) => out.push(t), stderr: (t: string) => out.push(t) };
    const args = ['sitl', 'ardupilot', '--max-rpm=8000', '--start-s=0.05', '--port=0', '--integrator=engine'];
    expect(await sitlCli(parseArgv(args), file, io)).toBe(0);
    await expect(sitlCli(parseArgv(['sitl', 'ardupilot', '--max-rpm=8000', '--integrator=euler']), file, io)).rejects.toBeInstanceOf(
      SitlUsageError,
    );
    expect(
      await sitlCli(parseArgv(['sitl', 'ardupilot', '--max-rpm=8000', '--start-s=0.05', '--port=0', '--integrator=local_rk4']), file, io),
    ).toBe(0);
  });

  it('--engine reference runs the bridge on the reference engine; a bad value or no --integrator engine is a usage error', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llull-sitl-ref-'));
    const file = path.join(dir, 'quad.llull.json');
    writeDocumentFile(file, quadDrone());
    const io = { stdout: () => undefined, stderr: () => undefined };
    const base = ['sitl', 'ardupilot', '--max-rpm=8000', '--start-s=0.05', '--port=0'];
    expect(await sitlCli(parseArgv([...base, '--integrator=engine', '--engine=reference']), file, io)).toBe(0);
    expect(await sitlCli(parseArgv([...base, '--integrator=engine', '--engine=mujoco']), file, io)).toBe(0);
    for (const bad of [
      ['--integrator=engine', '--engine=bullet'],
      ['--engine=reference'],
      ['--integrator=local_rk4', '--engine=reference'],
    ])
      await expect(sitlCli(parseArgv([...base, ...bad]), file, io)).rejects.toBeInstanceOf(SitlUsageError);
  });
});

describe('sitlCli --ground-contact', () => {
  it('plane runs the bridge on the engine plane (MuJoCo); bad uses are usage errors', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llull-sitl-plane-'));
    const file = path.join(dir, 'quad.llull.json');
    writeDocumentFile(file, quadDrone());
    const io = { stdout: () => undefined, stderr: () => undefined };
    const base = ['sitl', 'ardupilot', '--max-rpm=8000', '--start-s=0.05', '--port=0'];
    expect(await sitlCli(parseArgv([...base, '--integrator=engine', '--ground-contact=plane']), file, io)).toBe(0);
    expect(await sitlCli(parseArgv([...base, '--integrator=engine', '--ground-contact=inputs']), file, io)).toBe(0);
    for (const bad of [
      ['--integrator=engine', '--ground-contact=spring'],
      ['--ground-contact=plane'],
      ['--integrator=local_rk4', '--ground-contact=plane'],
      ['--integrator=engine', '--ground-contact=plane', '--rolling=0.02'],
      ['--integrator=engine', '--ground-contact=plane', '--no-ground'],
    ])
      await expect(sitlCli(parseArgv([...base, ...bad]), file, io)).rejects.toBeInstanceOf(SitlUsageError);
  });
});

describe('the engine plane on the reference engine', () => {
  it('the reference engine refuses the plane: the frame is an error reply naming it, not a crash', () => {
    const compiled = compileSitlVehicle(quadDrone(), { maxRpm: 8000 }, null);
    if ('error' in compiled) throw new Error(compiled.error);
    const session = createSitlSession(compiled, { integrator: 'engine', engine: createReferencePhysics(), engineGroundContact: 'plane' });
    const reply = session.handlePacket(encodeServoPacket({ frameRate: 400, frameCount: 0, pwm: hoverPwm(compiled) ?? [] }));
    expect(reply).toEqual({ error: expect.stringMatching(/refused the vehicle.*ground plane/) });
    session.dispose();
  });
});

describe('sitlCli', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llull-sitl-'));
  const out: string[] = [];
  const err: string[] = [];
  const io = { stdout: (t: string) => out.push(t), stderr: (t: string) => err.push(t) };
  const docOf = (name: string, doc: CadDocument): string => {
    const file = path.join(dir, name);
    writeDocumentFile(file, doc);
    return file;
  };

  it('refuses a wrong subcommand with exit 2', async () => {
    expect(await sitlCli(parseArgv(['sitl', 'gazebo']), 'x.json', io)).toBe(2);
    expect(await sitlCli(parseArgv(['sitl']), 'x.json', io)).toBe(2);
    expect(err.join('\n')).toContain('usage: llull sitl ardupilot|px4');
  });

  it('rejects bad numbers before opening a socket', async () => {
    const doc = docOf('quad.llull.json', quadDrone());
    for (const flag of ['--port=70000', '--port=1.5', '--frames=0', '--idle-s=-1', '--max-rpm=abc'])
      await expect(sitlCli(parseArgv(['sitl', 'ardupilot', '--max-rpm=8000', flag]), doc, io)).rejects.toBeInstanceOf(SitlUsageError);
  });

  it('exits 1 with the reason for a document without rotors', async () => {
    err.length = 0;
    expect(
      await sitlCli(parseArgv(['sitl', 'ardupilot']), docOf('bare.llull.json', airframe(1, [0.01, 0.01, 0.01], [0, 0, -9.80665])), io),
    ).toBe(1);
    expect(err.join('\n')).toContain('the document has no rotors');
  });

  it('rejects a malformed --wind-ned', async () => {
    const doc = docOf('quad2.llull.json', quadDrone());
    for (const flag of [
      '--wind-ned=1,2',
      '--wind-ned=a,b,c',
      '--wind-ned=1,,3',
      '--slope-deg=95',
      '--downhill-deg=30',
      '--downhill-bearing-deg=30',
      '--ground-friction=-1',
    ])
      await expect(sitlCli(parseArgv(['sitl', 'ardupilot', '--max-rpm=8000', flag]), doc, io)).rejects.toBeInstanceOf(SitlUsageError);
  });

  it('refuses both downhill flags together, and px4-only flags that are malformed', async () => {
    const doc = docOf('quad3.llull.json', quadDrone());
    const both = ['--slope-deg=5', '--downhill-deg=10', '--downhill-bearing-deg=10'];
    await expect(sitlCli(parseArgv(['sitl', 'ardupilot', '--max-rpm=8000', ...both]), doc, io)).rejects.toBeInstanceOf(SitlUsageError);
    for (const flag of ['--home=1,2', '--home=95,0,0', '--home=a,b,c', '--step-us=5', '--noise-seed=3', '--step-us=1.5'])
      await expect(sitlCli(parseArgv(['sitl', 'px4', '--max-rpm=8000', flag]), doc, io)).rejects.toBeInstanceOf(SitlUsageError);
  });

  it('converts a compass bearing to the world direction: east = +X, north = +Y, at a rotated site too', async () => {
    const site = { latitudeDeg: 48, longitudeDeg: 2, dateTime: '2026-06-21T12:00:00Z' };
    const doc = docOf('quad4.llull.json', quadDrone());
    const rotated = docOf('quad5.llull.json', execute(quadDrone(), 'set_site_context', { ...site, northAngleDeg: 90 }).document);
    const lineFor = async (bearing: number, file = doc): Promise<string> => {
      out.length = 0;
      const args = [
        'sitl',
        'ardupilot',
        '--max-rpm=8000',
        '--start-s=0.05',
        '--port=0',
        '--slope-deg=5',
        `--downhill-bearing-deg=${bearing}`,
      ];
      expect(await sitlCli(parseArgv(args), file, io)).toBe(0);
      return out.find((line) => line.includes('slope')) ?? '';
    };
    expect(await lineFor(90)).toContain('slope 5 deg downhill 0 deg');
    expect(await lineFor(0)).toContain('slope 5 deg downhill 90 deg');
    expect(await lineFor(270)).toContain('slope 5 deg downhill 180 deg');
    // site north = world -X: east = +Y (90), north = -X (180), south = +X (0)
    expect(await lineFor(90, rotated)).toContain('slope 5 deg downhill 90 deg');
    expect(await lineFor(0, rotated)).toContain('slope 5 deg downhill 180 deg');
    expect(await lineFor(180, rotated)).toContain('slope 5 deg downhill 0 deg');
  });

  it('flies with wind, friction and a slope from the flags: the fake ArduPilot reads velocity_wind', async () => {
    const probe = dgram.createSocket('udp4');
    await new Promise<void>((resolve) => probe.bind(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    probe.close();
    out.length = 0;
    const doc = docOf('wind.llull.json', quadDrone());
    const run = sitlCli(
      parseArgv([
        'sitl',
        'ardupilot',
        `--port=${port}`,
        '--max-rpm=8000',
        '--frames=2',
        '--start-s=10',
        '--wind-ned=1,2,0',
        '--ground-friction=0.5',
        '--rolling=0',
        '--slope-deg=10',
        '--downhill-deg=90',
      ]),
      doc,
      io,
    );
    while (!out.some((line) => line.includes('listening'))) await new Promise((r) => setTimeout(r, 10));
    const client = dgram.createSocket('udp4');
    await exchange(client, port, encodeServoPacket({ frameRate: 400, frameCount: 0, pwm: [1000, 1000, 1000, 1000] }));
    const reply = JSON.parse(
      await exchange(client, port, encodeServoPacket({ frameRate: 400, frameCount: 1, pwm: [1000, 1000, 1000, 1000] })),
    ) as { velocity_wind: number[] };
    client.close();
    expect(reply.velocity_wind).toEqual([1, 2, 0]);
    expect(await run).toBe(0);
  });

  it('serves one frame to a fake ArduPilot and prints the summary (exit 0)', async () => {
    const probe = dgram.createSocket('udp4');
    await new Promise<void>((resolve) => probe.bind(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    probe.close();
    out.length = 0;
    const doc = docOf('fly.llull.json', quadDrone());
    const run = sitlCli(
      parseArgv(['sitl', 'ardupilot', `--port=${port}`, '--max-rpm=8000', '--frames=1', '--start-s=10', '--quaternion', '--no-ground']),
      doc,
      io,
    );
    while (!out.some((line) => line.includes('listening'))) await new Promise((r) => setTimeout(r, 10));
    const client = dgram.createSocket('udp4');
    const reply = await exchange(client, port, encodeServoPacket({ frameRate: 400, frameCount: 0, pwm: [1500, 1500, 1500, 1500] }));
    client.close();
    expect(JSON.parse(reply)).toHaveProperty('quaternion');
    expect(await run).toBe(0);
    expect(out.join('\n')).toContain('1 frames, 0 refused packets, ended by max-frames');
  });
});
