/**
 * Lightweight, zero-dependency MQTT 3.1.1 over WebSockets client.
 * Supports CONNECT, SUBSCRIBE, PUBLISH (with retain), PINGREQ, automatic
 * broker failover, and instant mobile reconnect on visibility/network changes.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const DEFAULT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];

export function encodeRemainingLength(length) {
  const out = [];
  let x = length;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encodedByte |= 0x80;
    out.push(encodedByte);
  } while (x > 0);
  return out;
}

export function decodeRemainingLength(bytes, offset) {
  let multiplier = 1;
  let value = 0;
  let idx = offset;
  let encodedByte;
  do {
    if (idx >= bytes.length) return null; // incomplete packet
    encodedByte = bytes[idx++];
    value += (encodedByte & 127) * multiplier;
    if (multiplier > 128 * 128 * 128) {
      throw new Error('Malformed MQTT remaining length');
    }
    multiplier *= 128;
  } while ((encodedByte & 128) !== 0);
  return { length: value, nextOffset: idx };
}

function encodeMqttString(str) {
  const utf8 = textEncoder.encode(str);
  const out = new Uint8Array(2 + utf8.length);
  out[0] = (utf8.length >> 8) & 0xff;
  out[1] = utf8.length & 0xff;
  out.set(utf8, 2);
  return out;
}

function concatBytes(parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

export function buildConnectPacket(clientId, keepAliveSec = 30) {
  const protocolName = encodeMqttString('MQTT');
  const protocolLevel = new Uint8Array([0x04]); // 3.1.1
  const connectFlags = new Uint8Array([0x02]); // Clean session
  const keepAlive = new Uint8Array([(keepAliveSec >> 8) & 0xff, keepAliveSec & 0xff]);
  const clientIdBytes = encodeMqttString(clientId);

  const body = concatBytes([protocolName, protocolLevel, connectFlags, keepAlive, clientIdBytes]);
  const header = new Uint8Array([0x10, ...encodeRemainingLength(body.length)]);
  return concatBytes([header, body]);
}

export function buildSubscribePacket(packetId, topic) {
  const pid = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeMqttString(topic);
  const qos = new Uint8Array([0x00]); // QoS 0
  const body = concatBytes([pid, topicBytes, qos]);
  const header = new Uint8Array([0x82, ...encodeRemainingLength(body.length)]);
  return concatBytes([header, body]);
}

export function buildPublishPacket(topic, payloadStr, { retain = false } = {}) {
  const topicBytes = encodeMqttString(topic);
  const payloadBytes = textEncoder.encode(payloadStr);
  const body = concatBytes([topicBytes, payloadBytes]);
  const flags = retain ? 0x01 : 0x00;
  const header = new Uint8Array([0x30 | flags, ...encodeRemainingLength(body.length)]);
  return concatBytes([header, body]);
}

export function buildPingReqPacket() {
  return new Uint8Array([0xc0, 0x00]);
}

export function parsePackets(buffer) {
  const packets = [];
  let offset = 0;

  while (offset < buffer.length) {
    if (offset + 2 > buffer.length) break;
    const firstByte = buffer[offset];
    const type = firstByte >> 4;
    const rem = decodeRemainingLength(buffer, offset + 1);
    if (!rem) break;

    const packetEnd = rem.nextOffset + rem.length;
    if (packetEnd > buffer.length) break;

    const body = buffer.subarray(rem.nextOffset, packetEnd);

    if (type === 2 && body.length >= 2) {
      // CONNACK
      packets.push({ type: 'CONNACK', returnCode: body[1] });
    } else if (type === 9) {
      // SUBACK
      packets.push({ type: 'SUBACK' });
    } else if (type === 13) {
      // PINGRESP
      packets.push({ type: 'PINGRESP' });
    } else if (type === 3) {
      // PUBLISH
      const qos = (firstByte >> 1) & 0x03;
      const retain = (firstByte & 0x01) === 1;
      const topicLen = (body[0] << 8) | body[1];
      let pos = 2;
      const topic = textDecoder.decode(body.subarray(pos, pos + topicLen));
      pos += topicLen;
      if (qos > 0) pos += 2; // skip packet identifier for QoS 1/2
      const payload = textDecoder.decode(body.subarray(pos));
      packets.push({ type: 'PUBLISH', topic, payload, retain });
    }

    offset = packetEnd;
  }

  return {
    packets,
    remaining: offset < buffer.length ? buffer.subarray(offset) : new Uint8Array(0),
  };
}

export class MqttSyncClient {
  constructor({ brokers = DEFAULT_BROKERS, onStatus, onMessage } = {}) {
    this.brokers = brokers;
    this.brokerIndex = 0;
    this.onStatus = onStatus || (() => {});
    this.onMessage = onMessage || (() => {});

    this.ws = null;
    this.topic = null;
    this.connected = false;
    this.closedManually = false;
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.rxBuffer = new Uint8Array(0);
    this.packetId = 1;
    this.pendingPublish = null;
    this.clientId = `fb_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
  }

  connect(topic) {
    this.disconnect();
    this.topic = topic;
    this.closedManually = false;
    this.reconnectAttempts = 0;
    this._openSocket();
  }

  disconnect() {
    this.closedManually = true;
    this.connected = false;
    clearInterval(this.pingTimer);
    clearTimeout(this.reconnectTimer);
    this.pingTimer = null;
    this.reconnectTimer = null;
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
  }

  reconnectNow() {
    if (this.closedManually || !this.topic) return;
    if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(buildPingReqPacket());
      } catch {
        this._scheduleReconnect(100);
      }
      return;
    }
    clearTimeout(this.reconnectTimer);
    this._openSocket();
  }

  publish(payloadStr, { retain = true } = {}) {
    if (!this.topic) return false;
    this.pendingPublish = { payloadStr, retain };
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.ws.send(buildPublishPacket(this.topic, payloadStr, { retain }));
      this.pendingPublish = null;
      return true;
    } catch {
      return false;
    }
  }

  _openSocket() {
    if (this.closedManually || !this.topic) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.onStatus('offline');
      return;
    }

    const url = this.brokers[this.brokerIndex % this.brokers.length];
    this.onStatus('connecting');
    this.rxBuffer = new Uint8Array(0);

    let ws;
    try {
      ws = new WebSocket(url, 'mqtt');
      ws.binaryType = 'arraybuffer';
    } catch {
      this._failoverAndReconnect();
      return;
    }

    this.ws = ws;
    let connectTimeout = setTimeout(() => {
      if (!this.connected && this.ws === ws) {
        try { ws.close(); } catch {}
      }
    }, 8000);

    ws.onopen = () => {
      if (this.ws !== ws) return;
      ws.send(buildConnectPacket(this.clientId, 25));
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      const chunk = new Uint8Array(event.data);
      this.rxBuffer = concatBytes([this.rxBuffer, chunk]);
      const { packets, remaining } = parsePackets(this.rxBuffer);
      this.rxBuffer = remaining;

      for (const pkt of packets) {
        if (pkt.type === 'CONNACK') {
          clearTimeout(connectTimeout);
          if (pkt.returnCode === 0) {
            this.connected = true;
            this.reconnectAttempts = 0;
            this.onStatus('live');
            const pid = this.packetId++ & 0xffff || 1;
            ws.send(buildSubscribePacket(pid, this.topic));
            this._startPing();
            if (this.pendingPublish) {
              const { payloadStr, retain } = this.pendingPublish;
              this.pendingPublish = null;
              this.publish(payloadStr, { retain });
            }
          } else {
            ws.close();
          }
        } else if (pkt.type === 'PUBLISH') {
          this.onMessage(pkt.payload, { retain: pkt.retain });
        }
      }
    };

    ws.onerror = () => {
      // handled in onclose
    };

    ws.onclose = () => {
      clearTimeout(connectTimeout);
      if (this.ws !== ws) return;
      this.connected = false;
      clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (!this.closedManually) {
        this._failoverAndReconnect();
      }
    };
  }

  _startPing() {
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(buildPingReqPacket());
        } catch {
          this.ws.close();
        }
      }
    }, 20000);
  }

  _failoverAndReconnect() {
    this.reconnectAttempts++;
    this.brokerIndex = (this.brokerIndex + 1) % this.brokers.length;
    const delay = Math.min(15000, 1000 * Math.pow(1.6, Math.min(this.reconnectAttempts, 6)));
    this.onStatus(navigator?.onLine === false ? 'offline' : 'connecting');
    this._scheduleReconnect(delay);
  }

  _scheduleReconnect(delay) {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this._openSocket(), delay);
  }
}
