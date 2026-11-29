/** An in-test MQTT 3.1.1 broker on an ephemeral loopback port: records what clients send, publishes on demand, can drop or corrupt connections. */

import net from 'node:net';

export interface FakeBroker {
  readonly port: number;
  readonly connects: () => number;
  readonly subscribed: () => string[];
  readonly pubacks: () => number[];
  readonly pings: () => number;
  /** PUBLISH `payload` on `topic` to every client whose filters match. */
  publish(topic: string, payload: string, qos?: 0 | 1, packetId?: number): void;
  raw(bytes: Buffer): void;
  dropClients(): void;
  close(): Promise<void>;
}

const text = (value: string): number[] => [...Buffer.concat([Buffer.from([value.length >> 8, value.length & 255]), Buffer.from(value)])];

function matches(filter: string, topic: string): boolean {
  const f = filter.split('/');
  const t = topic.split('/');
  for (const [i, part] of f.entries()) {
    if (part === '#') return true;
    if (i >= t.length || (part !== '+' && part !== t[i])) return false;
  }
  return f.length === t.length;
}

export async function startFakeBroker(): Promise<FakeBroker> {
  const clients = new Map<net.Socket, string[]>();
  let connects = 0;
  let pings = 0;
  const subscribed: string[] = [];
  const pubacks: number[] = [];
  const server = net.createServer((socket) => {
    connects += 1;
    clients.set(socket, []);
    let pending = Buffer.alloc(0);
    socket.on('error', () => undefined);
    socket.on('close', () => clients.delete(socket));
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 2) {
        const length = pending[1] as number;
        if (pending.length < 2 + length) break;
        const body = pending.subarray(2, 2 + length);
        const type = (pending[0] as number) >> 4;
        pending = pending.subarray(2 + length);
        if (type === 1) socket.write(Buffer.from([0x20, 2, 0, 0]));
        if (type === 12) {
          pings += 1;
          socket.write(Buffer.from([0xd0, 0]));
        }
        if (type === 4) pubacks.push(body.readUInt16BE(0));
        if (type === 8) {
          const filters: string[] = [];
          for (let at = 2; at < body.length; ) {
            const n = body.readUInt16BE(at);
            filters.push(body.subarray(at + 2, at + 2 + n).toString());
            at += 3 + n;
          }
          clients.set(socket, filters);
          subscribed.push(...filters);
          socket.write(Buffer.from([0x90, 2 + filters.length, body[0] as number, body[1] as number, ...filters.map(() => 1)]));
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    connects: () => connects,
    subscribed: () => subscribed,
    pubacks: () => pubacks,
    pings: () => pings,
    publish(topic, payload, qos = 0, packetId = 1) {
      const body = [...text(topic), ...(qos === 1 ? [packetId >> 8, packetId & 255] : []), ...Buffer.from(payload)];
      const frame = Buffer.from([0x30 | (qos << 1), ...varint(body.length), ...body]);
      for (const [socket, filters] of clients) if (filters.some((filter) => matches(filter, topic))) socket.write(frame);
    },
    raw: (bytes) => clients.forEach((_filters, socket) => socket.write(bytes)),
    dropClients: () => clients.forEach((_filters, socket) => socket.destroy()),
    close: () =>
      new Promise<void>((resolve) => {
        clients.forEach((_filters, socket) => socket.destroy());
        server.close(() => resolve());
      }),
  };
}

function varint(length: number): number[] {
  const out: number[] = [];
  let rest = length;
  do {
    const digit = rest % 128;
    rest = Math.floor(rest / 128);
    out.push(rest > 0 ? digit | 128 : digit);
  } while (rest > 0);
  return out;
}

export async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > until) throw new Error('timed out waiting for the condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
