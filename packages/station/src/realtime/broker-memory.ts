import {
  assertClinicId,
  createAsyncEventQueue,
  normalizeEventInput,
  type RealtimeBroker,
  type RealtimeEventInput,
  type RealtimeMessage,
  type RealtimeSubscription,
  type SubscribeOptions,
} from './broker';

export interface MemoryRealtimeOptions {
  /** Max buffered events retained per clinic for `Last-Event-ID` reconnect replay. Default 200. */
  maxBuffer?: number;
}

interface ClinicChannel {
  seq: number;
  buffer: Array<{ seq: number; msg: RealtimeMessage }>;
  listeners: Set<(msg: RealtimeMessage) => void>;
}

/**
 * In-memory realtime broker for unit tests and single-process dev.
 * Supports monotonic `id` cursors and `Last-Event-ID` reconnect replay within `maxBuffer`.
 */
export function createMemoryRealtime(options: MemoryRealtimeOptions = {}): RealtimeBroker {
  const maxBuffer = options.maxBuffer ?? 200;
  if (!Number.isInteger(maxBuffer) || maxBuffer < 1) {
    throw new RangeError('maxBuffer must be >= 1');
  }
  const channels = new Map<string, ClinicChannel>();

  function channelOf(clinicId: string): ClinicChannel {
    let ch = channels.get(clinicId);
    if (!ch) {
      ch = { seq: 0, buffer: [], listeners: new Set() };
      channels.set(clinicId, ch);
    }
    return ch;
  }

  return {
    kind: 'memory',

    async publish(clinicId: string, event: RealtimeEventInput): Promise<RealtimeMessage> {
      assertClinicId(clinicId);
      const norm = normalizeEventInput(event);
      const ch = channelOf(clinicId);
      const seq = ++ch.seq;
      const msg: RealtimeMessage = {
        id: String(seq),
        clinicId,
        eventId: norm.eventId,
        type: norm.type,
        payload: norm.payload,
        occurredAt: norm.occurredAt,
      };
      ch.buffer.push({ seq, msg });
      if (ch.buffer.length > maxBuffer) {
        ch.buffer.splice(0, ch.buffer.length - maxBuffer);
      }
      for (const listener of ch.listeners) {
        listener(msg);
      }
      return msg;
    },

    async subscribe(
      clinicId: string,
      subOptions: SubscribeOptions = {},
    ): Promise<RealtimeSubscription> {
      assertClinicId(clinicId);
      const ch = channelOf(clinicId);
      const listener = (msg: RealtimeMessage): void => queue.push(msg);

      const queue = createAsyncEventQueue(() => {
        ch.listeners.delete(listener);
      }, subOptions.signal);

      if (subOptions.lastEventId) {
        const lastSeq = Number(subOptions.lastEventId);
        if (Number.isInteger(lastSeq) && lastSeq >= 0) {
          for (const entry of ch.buffer) {
            if (entry.seq > lastSeq) queue.push(entry.msg);
          }
        }
      }

      if (!subOptions.signal?.aborted) {
        ch.listeners.add(listener);
      }

      return queue.subscription;
    },
  };
}
