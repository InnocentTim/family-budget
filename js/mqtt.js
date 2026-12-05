/**
 * Lightweight, zero-dependency MQTT 3.1.1 over WebSockets client.
 * Supports CONNECT, single & multi-topic SUBSCRIBE, PUBLISH (with retain),
 * split-channel topic routing (`state`, `img/+`, `req`), PINGREQ, automatic
 * broker failover, and instant mobile reconnect on visibility/network changes.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const DEFAULT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];

export function buildRoomTopics(topicHash) {
  const base = `familybudget/v1/${topicHash}`;
  const state = `${base}/state`;
  const imgPrefix = `${base}/img/`;
  const imgWildcard = `${base}/img/+`;
  const req = `${base}/req`;
  return { state, imgPrefix, imgWildcard, req, all: [state, imgWildcard, req] };
}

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

export function buildSubscribePacket(packetId, topicOrTopics) {
  const topicList = Array.isArray(topicOrTopics)
    ? topicOrTopics.filter(Boolean)
    : [topicOrTopics].filter(Boolean);
  if (topicList.length === 0) {
    throw new Error('At least one MQTT topic is required.');
  }

  const pid = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const parts = [pid];
  for (const topic of topicList) {
    parts.push(encodeMqttString(topic), new Uint8Array([0x00])); // QoS 0
  }
  const body = concatBytes(parts);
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
    } else if (type === 3 && body.length >= 2) {
      // PUBLISH
      const qos = (firstByte >> 1) & 0x03;
      const retain = (firstByte & 0x01) === 1;
      const topicLen = (body[0] << 8) | body[1];
      let pos = 2;
      if (pos + topicLen <= body.length) {
        const topic = textDecoder.decode(body.subarray(pos, pos + topicLen));
        pos += topicLen;
        if (qos > 0) pos += 2; // skip packet identifier for QoS 1/2
        if (pos <= body.length) {
          const payload = textDecoder.decode(body.subarray(pos));
          packets.push({ type: 'PUBLISH', topic, payload, retain });
        }
      }
    }

    offset = packetEnd;
  }

  return {
    packets,
    remaining: offset < buffer.length ? buffer.subarray(offset) : new Uint8Array(0),
  };
}

const MAX_PENDING_PUBLISHES = 50;

export class MqttSyncClient {
  constructor({
    brokers = DEFAULT_BROKERS,
    topic = null,
    topics = null,
    topicAware = false,
    onStatus,
    onMessage,
    onTopicMessage,
  } = {}) {
    this.brokers = brokers;
    this.brokerIndex = 0;
    this.onStatus = onStatus || (() => {});
    this.onMessage = onMessage || (() => {});
    this.onTopicMessage = onTopicMessage || null;
    this.multiTopicMode = Boolean(topicAware || Array.isArray(topics));

    this.ws = null;
    this.topics = Array.isArray(topics)
      ? [...new Set(topics.filter(Boolean))]
      : (topic ? [topic] : []);
    this.topic = this.topics[0] || null;
    this.connected = false;
    this.closedManually = false;
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.connectTimeout = null;
    this.reconnectAttempts = 0;
    this.rxBuffer = new Uint8Array(0);
    this.packetId = 1;
    this.pendingPublishes = new Map();
    this.clientId = `fb_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
  }

  _nextPacketId() {
    const pid = this.packetId;
    this.packetId = (this.packetId % 0xffff) + 1;
    return pid;
  }

  _isSocketOpen() {
    const openState = globalThis.WebSocket?.OPEN ?? 1;
    return Boolean(this.connected && this.ws && this.ws.readyState === openState);
  }

  connect(topicOrTopics) {
    const prevTopics = [...this.topics];
    let nextTopics = prevTopics;
    if (Array.isArray(topicOrTopics)) {
      this.multiTopicMode = true;
      nextTopics = [...new Set(topicOrTopics.filter(Boolean))];
    } else if (typeof topicOrTopics === 'string' && topicOrTopics) {
      nextTopics = [topicOrTopics];
    }

    const topicsChanged =
      topicOrTopics !== undefined &&
      (nextTopics.length !== prevTopics.length ||
        nextTopics.some((t, i) => t !== prevTopics[i]));

    const preservePending = !topicsChanged && !this.ws && !this.closedManually;
    this._disconnectInternal({ clearPending: !preservePending });

    this.topics = nextTopics;
    this.topic = this.topics[0] || null;
    this.closedManually = false;
    this.reconnectAttempts = 0;
    this._openSocket();
  }

  _disconnectInternal({ clearPending = true } = {}) {
    this.closedManually = true;
    this.connected = false;
    clearInterval(this.pingTimer);
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.connectTimeout);
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.connectTimeout = null;
    if (clearPending) {
      this.pendingPublishes.clear();
    }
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

  disconnect() {
    this._disconnectInternal({ clearPending: true });
  }

  reconnectNow() {
    if (this.closedManually || this.topics.length === 0) return;
    if (this._isSocketOpen()) {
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

  subscribeTopic(topic) {
    if (typeof topic !== 'string' || !topic) return false;
    if (!this.topics.includes(topic)) {
      this.topics.push(topic);
      if (!this.topic) this.topic = topic;
    }
    if (this._isSocketOpen()) {
      try {
        this.ws.send(buildSubscribePacket(this._nextPacketId(), topic));
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  _queuePendingPublish(topic, payloadStr, retain) {
    if (this.pendingPublishes.has(topic)) {
      this.pendingPublishes.delete(topic);
    } else if (this.pendingPublishes.size >= MAX_PENDING_PUBLISHES) {
      const oldestKey = this.pendingPublishes.keys().next().value;
      if (oldestKey !== undefined) {
        this.pendingPublishes.delete(oldestKey);
      }
    }
    this.pendingPublishes.set(topic, { topic, payloadStr, retain });
  }

  publishTopic(topic, payloadStr, { retain = false } = {}) {
    if (typeof topic !== 'string' || !topic) return false;
    if (!this._isSocketOpen()) {
      this._queuePendingPublish(topic, payloadStr, retain);
      return false;
    }
    try {
      this.ws.send(buildPublishPacket(topic, payloadStr, { retain }));
      this.pendingPublishes.delete(topic);
      return true;
    } catch {
      this._queuePendingPublish(topic, payloadStr, retain);
      return false;
    }
  }

  publish(payloadStr, { retain = true } = {}) {
    if (!this.topic) return false;
    return this.publishTopic(this.topic, payloadStr, { retain });
  }

  _openSocket() {
    if (this.closedManually || this.topics.length === 0) return;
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
    clearTimeout(this.connectTimeout);
    const connectTimeout = setTimeout(() => {
      if (!this.connected && this.ws === ws) {
        try { ws.close(); } catch {}
      }
    }, 8000);
    this.connectTimeout = connectTimeout;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      ws.send(buildConnectPacket(this.clientId, 25));
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      const chunk = new Uint8Array(event.data);
      this.rxBuffer = concatBytes([this.rxBuffer, chunk]);
      let packets;
      let remaining;
      try {
        ({ packets, remaining } = parsePackets(this.rxBuffer));
      } catch {
        this.rxBuffer = new Uint8Array(0);
        try { ws.close(); } catch {}
        return;
      }
      this.rxBuffer = remaining;

      for (const pkt of packets) {
        if (pkt.type === 'CONNACK') {
          clearTimeout(connectTimeout);
          if (this.connectTimeout === connectTimeout) {
            this.connectTimeout = null;
          }
          if (pkt.returnCode === 0) {
            this.connected = true;
            this.reconnectAttempts = 0;
            this.onStatus('live');
            if (this.topics.length > 0) {
              ws.send(buildSubscribePacket(this._nextPacketId(), this.topics));
            }
            this._startPing();
            if (this.pendingPublishes.size > 0) {
              const queued = Array.from(this.pendingPublishes.values());
              this.pendingPublishes.clear();
              for (const item of queued) {
                this.publishTopic(item.topic, item.payloadStr, { retain: item.retain });
              }
            }
          } else {
            ws.close();
          }
        } else if (pkt.type === 'PUBLISH') {
          const meta = { retain: pkt.retain, topic: pkt.topic };
          if (this.onTopicMessage) {
            this.onTopicMessage(pkt.topic, pkt.payload, meta);
          }
          if (this.multiTopicMode) {
            this.onMessage(pkt.topic, pkt.payload, { retain: pkt.retain });
          } else {
            this.onMessage(pkt.payload, meta);
          }
        }
      }
    };

    ws.onerror = () => {
      // handled in onclose
    };

    ws.onclose = () => {
      clearTimeout(connectTimeout);
      if (this.connectTimeout === connectTimeout) {
        this.connectTimeout = null;
      }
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
      if (this._isSocketOpen()) {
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
