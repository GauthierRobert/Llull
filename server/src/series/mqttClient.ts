/** A reconnecting MQTT 3.1.1 subscriber over node:net (CONNECT clean session, SUBSCRIBE QoS 1, PUBACK, PINGREQ keepalive, backoff). Local brokers only. */

import net from 'node:net';
import { randomBytes } from 'node:crypto';
import {
  MqttProtocolError,
  PacketReader,
  connectPacket,
  disconnectPacket,
  pingreqPacket,
  pubackPacket,
  subscribePacket,
  type MqttPacket,
} from './mqttPackets';

const LOCAL_BROKER_HOSTS: ReadonlyArray<string> = ['localhost', '127.0.0.1', '::1'];

export interface MqttSubscriberOptions {
  readonly host: string;
  readonly port: number;
  readonly topics: ReadonlyArray<string>;
  readonly onMessage: (topic: string, payload: Uint8Array) => void;
  readonly keepAliveSeconds?: number;
  readonly backoffMs?: { readonly initial: number; readonly max: number };
}

export interface MqttSubscriber {
  /** True between a successful CONNACK and the next disconnect. */
  connected(): boolean;
  close(): void;
}

/** `[::1]` -> `::1`, lower case; null when the host is not this machine. */
export function localBrokerHost(host: string): string | null {
  const normal = host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1');
  return LOCAL_BROKER_HOSTS.includes(normal) ? normal : null;
}

/**
 * Start a subscriber; it connects now and after every drop, until `close`.
 * @failure a non-local host throws (defence in depth: the command refuses it first, TWIN_BROKER_NOT_LOCAL)
 */
export function startMqttSubscriber(options: MqttSubscriberOptions): MqttSubscriber {
  const host = localBrokerHost(options.host);
  if (host === null) throw new Error(`MQTT host '${options.host}' is not this machine (local brokers only)`);
  const keepAlive = options.keepAliveSeconds ?? 30;
  const backoff = options.backoffMs ?? { initial: 500, max: 30_000 };
  const clientId = `llull-${randomBytes(6).toString('hex')}`;
  let socket: net.Socket | null = null;
  let isConnected = false;
  let closed = false;
  let delay = backoff.initial;
  let retry: NodeJS.Timeout | null = null;
  let ping: NodeJS.Timeout | null = null;
  let lastReceived = 0;

  const drop = (): void => {
    isConnected = false;
    if (ping !== null) clearInterval(ping);
    ping = null;
    socket?.destroy();
  };

  const handle = (packet: MqttPacket, current: net.Socket): void => {
    if (packet.type === 'connack') {
      if (packet.returnCode !== 0) throw new MqttProtocolError(`CONNACK refused (code ${packet.returnCode})`);
      isConnected = true;
      delay = backoff.initial;
      current.write(subscribePacket(1, options.topics));
    } else if (packet.type === 'publish') {
      if (packet.qos === 1) current.write(pubackPacket(packet.packetId));
      options.onMessage(packet.topic, packet.payload);
    }
  };

  const connect = (): void => {
    retry = null;
    const current = net.connect({ host, port: options.port });
    socket = current;
    const reader = new PacketReader();
    current.setNoDelay(true);
    current.on('connect', () => {
      lastReceived = Date.now();
      current.write(connectPacket(clientId, keepAlive));
      ping = setInterval(
        () => {
          if (Date.now() - lastReceived > keepAlive * 2000) current.destroy();
          else current.write(pingreqPacket());
        },
        Math.max(10, (keepAlive * 1000) / 2),
      );
      ping.unref();
    });
    current.on('data', (chunk: Buffer) => {
      lastReceived = Date.now();
      try {
        for (const packet of reader.push(chunk)) handle(packet, current);
      } catch (error) {
        if (!(error instanceof MqttProtocolError)) console.warn('[series] MQTT message handler failed:', error);
        current.destroy();
      }
    });
    current.on('error', () => undefined);
    current.on('close', () => {
      if (socket !== current) return;
      drop();
      socket = null;
      if (closed) return;
      retry = setTimeout(connect, delay);
      retry.unref();
      delay = Math.min(backoff.max, delay * 2);
    });
  };

  connect();
  return {
    connected: () => isConnected,
    close() {
      closed = true;
      if (retry !== null) clearTimeout(retry);
      if (socket?.writable === true) socket.end(disconnectPacket());
      drop();
    },
  };
}
