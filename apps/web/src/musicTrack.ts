/** The `AudioPlayer.music` contract: the HTMLAudioElement subset the host lifecycle uses. */
export interface MusicChannelTrack {
  readonly dataset: Record<string, string | undefined>;
  loop: boolean;
  readonly paused: boolean;
  readonly ended: boolean;
  play(): Promise<void>;
  pause(): void;
}

export interface MusicTrackHost {
  context(): AudioContext;
  /** The music channel gain: holds `musicPercent * 0.2`. */
  output(): AudioNode;
  load(url: string): Promise<AudioBuffer>;
}

/** One music-channel track, played from a decoded buffer: the `CDLongAudioSource` analog.
 *
 *  Music used to be an HTMLAudioElement. iPhone WebKit locks element volume (a write reads back,
 *  then a queued task reverts it), and routing the element through `createMediaElementSource` was
 *  observed on an iPhone to ignore the music gain at some levels, silence the effect channel at
 *  others, and break up when raised. The effect channel's decoded-buffer path was the one observed
 *  there to honour its gain, so music now uses it as well.
 *
 *  Duck-types the HTMLAudioElement subset that the host and full-trust mods use: play(), pause(),
 *  paused, ended, loop, currentTime, duration, dataset, src, volume, playbackRate and
 *  preservesPitch. */
export class MusicTrack implements MusicChannelTrack {
  readonly dataset: Record<string, string | undefined> = {};
  /** Accepted for HTMLMediaElement compatibility; buffer playback always shifts pitch with rate. */
  preservesPitch = true;
  private buffer: AudioBuffer | undefined;
  private source: AudioBufferSourceNode | undefined;
  private trackGain: GainNode | undefined;
  private looping = false;
  private startedAt = 0;
  private offset = 0;
  private rate = 1;
  private level = 1;
  private isPaused = true;
  private isEnded = false;
  private playRequest = 0;

  constructor(private readonly host: MusicTrackHost, readonly src: string) {
    // Opt-in browser-scenario observation of every music track created (replaces wrapping
    // `window.Audio`, which no longer sees the music channel). Nothing reads it back.
    const log = (globalThis as { __DIB_MUSIC_TRACK_LOG__?: unknown }).__DIB_MUSIC_TRACK_LOG__;
    if (Array.isArray(log)) log.push(this);
  }

  get paused(): boolean {
    return this.isPaused;
  }

  get ended(): boolean {
    return this.isEnded;
  }

  get duration(): number {
    return this.buffer?.duration ?? Number.NaN;
  }

  get loop(): boolean {
    return this.looping;
  }

  set loop(value: boolean) {
    this.looping = value;
    if (this.source) this.source.loop = value;
  }

  /** Per-track multiplier under the channel gain, as element volume was under the channel. */
  get volume(): number {
    return this.level;
  }

  set volume(value: number) {
    if (!(value >= 0 && value <= 1)) throw new RangeError(`music track volume out of range: ${value}`);
    this.level = value;
    if (this.trackGain) this.trackGain.gain.value = value;
  }

  get playbackRate(): number {
    return this.rate;
  }

  set playbackRate(value: number) {
    if (this.source) {
      this.offset = this.position();
      this.startedAt = this.host.context().currentTime;
      this.source.playbackRate.value = value;
    }
    this.rate = value;
  }

  get currentTime(): number {
    return this.position();
  }

  set currentTime(value: number) {
    const playing = this.source !== undefined;
    this.stopSource();
    this.offset = Math.max(0, value);
    this.isEnded = false;
    if (playing) this.startSource();
  }

  play(): Promise<void> {
    if (!this.isPaused) return Promise.resolve();
    this.isPaused = false;
    // HTMLMediaElement restarts an ended, non-looping track from the beginning.
    if (this.isEnded) {
      this.isEnded = false;
      this.offset = 0;
    }
    const request = ++this.playRequest;
    if (this.buffer) {
      this.startSource();
      return Promise.resolve();
    }
    return this.host.load(this.src).then((buffer) => {
      this.buffer = buffer;
      if (request === this.playRequest && !this.isPaused) this.startSource();
    }, (error: unknown) => {
      if (request === this.playRequest) this.isPaused = true;
      throw error;
    });
  }

  pause(): void {
    if (this.isPaused) return;
    this.offset = this.position();
    this.isPaused = true;
    this.playRequest++;
    this.stopSource();
  }

  private position(): number {
    const buffer = this.buffer;
    if (!this.source || !buffer) return this.offset;
    const position = this.offset + (this.host.context().currentTime - this.startedAt) * this.rate;
    if (this.looping && buffer.duration > 0) return position % buffer.duration;
    return Math.min(position, buffer.duration);
  }

  private startSource(): void {
    const buffer = this.buffer;
    if (!buffer) throw new Error(`music track started before decode: ${this.src}`);
    const context = this.host.context();
    if (!this.trackGain) {
      this.trackGain = context.createGain();
      this.trackGain.gain.value = this.level;
      this.trackGain.connect(this.host.output());
    }
    let offset = this.offset;
    if (offset >= buffer.duration) offset = this.looping && buffer.duration > 0 ? offset % buffer.duration : buffer.duration;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = this.looping;
    source.playbackRate.value = this.rate;
    source.connect(this.trackGain);
    source.onended = () => {
      if (this.source !== source) return;
      // Natural end of a non-looping track (stopSource clears `source` before stopping).
      this.source = undefined;
      source.disconnect();
      this.offset = buffer.duration;
      this.isPaused = true;
      this.isEnded = true;
    };
    source.start(0, offset);
    this.source = source;
    this.startedAt = context.currentTime;
    this.offset = offset;
  }

  private stopSource(): void {
    const source = this.source;
    if (!source) return;
    this.source = undefined;
    source.onended = null;
    source.stop();
    source.disconnect();
  }
}
