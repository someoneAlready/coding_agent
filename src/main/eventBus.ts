import type { SessionEventEnvelope } from '@shared/types'

/**
 * Streaming a turn can produce hundreds of frames per second. Forwarding each
 * one as its own IPC message is the main source of renderer jank, so events are
 * accumulated for one frame's worth of wall clock and sent as a single batch.
 * Consecutive deltas targeting the same block are merged into one.
 */
const FLUSH_INTERVAL_MS = 16
const MAX_BATCH = 512

export class EventBus {
  private queue: SessionEventEnvelope[] = []
  private timer: NodeJS.Timeout | null = null
  private readonly send: (batch: SessionEventEnvelope[]) => void

  constructor(send: (batch: SessionEventEnvelope[]) => void) {
    this.send = send
  }

  push(envelope: SessionEventEnvelope): void {
    this.queue.push(envelope)
    if (this.queue.length >= MAX_BATCH) {
      this.flush()
      return
    }
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), FLUSH_INTERVAL_MS)
    }
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (!this.queue.length) return
    const batch = coalesce(this.queue)
    this.queue = []
    this.send(batch)
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.queue = []
  }
}

/**
 * Collapse runs of `item:update` for the same assistant item, keeping only the
 * latest state (each update already carries the full item). Other event kinds
 * are preserved in order because adding/removing items is order-sensitive.
 */
function coalesce(events: SessionEventEnvelope[]): SessionEventEnvelope[] {
  const out: SessionEventEnvelope[] = []
  const lastUpdateIndex = new Map<string, number>()

  for (const envelope of events) {
    const key = `${envelope.localId}:${envelope.event.type === 'item:update' ? envelope.event.item.id : ''}`
    if (envelope.event.type === 'item:update') {
      const existing = lastUpdateIndex.get(key)
      if (existing !== undefined) {
        out[existing] = envelope
        continue
      }
      lastUpdateIndex.set(key, out.length)
    }
    out.push(envelope)
  }
  return out
}
