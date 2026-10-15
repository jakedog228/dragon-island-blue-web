import { vi } from "vitest";

/** Minimal scripted WebAudio graph: enough to follow a source to the destination and read the
 *  gain it is actually heard at. `currentTime` is advanced by the test. */
export interface FakeNode {
  output?: FakeNode | { kind: "destination" };
  disconnected: boolean;
  connect(node: FakeNode | { kind: "destination" }): FakeNode | { kind: "destination" };
  disconnect(): void;
}

export interface FakeGain extends FakeNode {
  gain: { value: number };
}

export interface FakeSource extends FakeNode {
  buffer: { duration: number } | null;
  loop: boolean;
  playbackRate: { value: number };
  started: boolean;
  stopped: boolean;
  startOffset: number | undefined;
  onended: (() => void) | null;
  start(when?: number, offset?: number): void;
  stop(): void;
  /** Simulate a natural end (non-looping playback reaching the buffer's end). */
  finish(): void;
}

function node<T extends object>(extra: T): T & FakeNode {
  return Object.assign({
    disconnected: false,
    connect(this: FakeNode, next: FakeNode | { kind: "destination" }) { this.output = next; this.disconnected = false; return next; },
    disconnect(this: FakeNode) { delete this.output; this.disconnected = true; },
  }, extra);
}

export class FakeWebAudio {
  state: string = "running";
  currentTime = 0;
  readonly destination = { kind: "destination" as const };
  readonly gains: FakeGain[] = [];
  readonly sources: FakeSource[] = [];
  /** Duration of the next decoded buffer. */
  nextDuration = 60;
  readonly decodeAudioData = vi.fn(async () => ({ duration: this.nextDuration }));
  readonly resume = vi.fn(async () => { this.state = "running"; });
  readonly suspend = vi.fn(async () => { this.state = "suspended"; });
  readonly close = vi.fn(async () => { this.state = "closed"; });

  createGain(): FakeGain {
    const gain = node({ gain: { value: 1 } });
    this.gains.push(gain);
    return gain;
  }

  createBufferSource(): FakeSource {
    const source: FakeSource = node({
      buffer: null as { duration: number } | null,
      loop: false,
      playbackRate: { value: 1 },
      started: false,
      stopped: false,
      startOffset: undefined as number | undefined,
      onended: null as (() => void) | null,
      start(this: FakeSource, _when?: number, offset?: number) { this.started = true; this.startOffset = offset; },
      stop(this: FakeSource) { this.stopped = true; },
      finish(this: FakeSource) { this.onended?.(); },
    });
    this.sources.push(source);
    return source;
  }

  /** Product of every gain between `from` and the destination; 0 when it never gets there. */
  audibleGain(from: FakeNode): number {
    let level = 1;
    let current: FakeNode | { kind: "destination" } | undefined = from;
    for (let hops = 0; current !== undefined && hops < 16; hops++) {
      if ("kind" in current) return level;
      if ("gain" in current) level *= (current as FakeGain).gain.value;
      current = current.output;
    }
    return 0;
  }

  /** Sources currently started, not stopped and still connected. */
  playing(): FakeSource[] {
    return this.sources.filter((source) => source.started && !source.stopped && !source.disconnected);
  }
}

/** Install `context` as the global AudioContext and a fetch that serves any URL. */
export function stubWebAudio(context: FakeWebAudio): void {
  vi.stubGlobal("AudioContext", function AudioContext() { return context; });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) })));
}

export const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
