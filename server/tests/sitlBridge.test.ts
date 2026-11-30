/** The ArduPilot JSON SITL transport: a fake ArduPilot over UDP loopback sends servo packets and reads the JSON replies. */
import dgram from 'node:dgram';
import { describe, expect, it } from 'vitest';
import { compileSitlVehicle, createSitlSession, hoverPwm } from '@dynamics/index';
import { encodeServoPacket } from '@dynamics/flight/sitl/ardupilotWire';
import { startSitlBridge } from '../src/flight/sitlBridge';
import { quadDrone } from '../../tests/unit/flight/flightFixture';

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
