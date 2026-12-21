import { EventEmitter } from 'node:events';
import type { Snapshot } from './types.js';

/** Internal bus: the poller publishes, SSE routes consume. */
export class Bus {
  private readonly ee = new EventEmitter();

  constructor() {
    this.ee.setMaxListeners(50);
  }

  emitSnapshot(snapshot: Snapshot): void {
    this.ee.emit('snapshot', snapshot);
  }

  onSnapshot(cb: (s: Snapshot) => void): () => void {
    this.ee.on('snapshot', cb);
    return () => this.ee.off('snapshot', cb);
  }

  emitHealthChange(source: string, ok: boolean): void {
    this.ee.emit('health', { source, ok });
  }
}
