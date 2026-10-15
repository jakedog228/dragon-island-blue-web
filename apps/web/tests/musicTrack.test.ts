import { describe, expect, it, vi } from "vitest";
import { MusicTrack, type MusicTrackHost } from "../src/musicTrack.js";
import { FakeWebAudio, settle, type FakeGain } from "./fakeWebAudio.js";

function setup(duration = 10) {
  const context = new FakeWebAudio();
  const channel = context.createGain();
  channel.gain.value = 0.1;
  channel.connect(context.destination);
  let finishLoad!: () => void;
  let failLoad!: (error: unknown) => void;
  const host: MusicTrackHost = {
    context: () => context as unknown as AudioContext,
    output: () => channel as unknown as AudioNode,
    load: vi.fn(() => new Promise<AudioBuffer>((resolve, reject) => {
      finishLoad = () => resolve({ duration } as AudioBuffer);
      failLoad = reject;
    })),
  };
  const track = new MusicTrack(host, "blob:track");
  return { context, channel, host, track, finishLoad: () => finishLoad(), failLoad: (e: unknown) => failLoad(e) };
}

describe("buffered music track", () => {
  it("plays under the channel gain and resumes from the paused position", async () => {
    const { context, track, finishLoad } = setup();
    track.loop = true;
    const played = track.play();
    expect(track.paused).toBe(false);
    finishLoad();
    await played;
    const first = context.playing()[0]!;
    expect(first.loop).toBe(true);
    expect(context.audibleGain(first)).toBeCloseTo(0.1);
    context.currentTime = 4;
    expect(track.currentTime).toBe(4);
    track.pause();
    expect(track.paused).toBe(true);
    expect(first.stopped).toBe(true);
    context.currentTime = 9;
    expect(track.currentTime).toBe(4);
    await track.play();
    const second = context.playing()[0]!;
    expect(second).not.toBe(first);
    expect(second.startOffset).toBe(4);
    context.currentTime = 12;
    expect(track.currentTime).toBe(7);
  });

  it("wraps a looping position and ends a non-looping track like a media element", async () => {
    const looping = setup(10);
    looping.track.loop = true;
    const loopPlay = looping.track.play();
    looping.finishLoad();
    await loopPlay;
    looping.context.currentTime = 25;
    expect(looping.track.currentTime).toBe(5);

    const once = setup(10);
    const played = once.track.play();
    once.finishLoad();
    await played;
    const source = once.context.playing()[0]!;
    source.finish();
    expect(once.track).toMatchObject({ ended: true, paused: true, currentTime: 10 });
    await once.track.play();
    expect(once.track.ended).toBe(false);
    expect(once.context.playing()[0]!.startOffset).toBe(0);
  });

  it("does not start when paused before its decode finishes, and reports load failure", async () => {
    const pending = setup();
    const played = pending.track.play();
    pending.track.pause();
    pending.finishLoad();
    await played;
    expect(pending.context.sources).toHaveLength(0);

    const failing = setup();
    const failure = new Error("decode failed");
    const attempt = failing.track.play();
    failing.failLoad(failure);
    await expect(attempt).rejects.toBe(failure);
    expect(failing.track.paused).toBe(true);
  });

  it("supports the element subset full-trust mods use: volume, playbackRate and seeking", async () => {
    const { context, track, finishLoad } = setup(100);
    track.volume = 0.5;
    const played = track.play();
    finishLoad();
    await played;
    let source = context.playing()[0]!;
    expect(context.audibleGain(source)).toBeCloseTo(0.05);
    expect(() => { track.volume = 1.5; }).toThrow(RangeError);

    context.currentTime = 4;
    track.preservesPitch = false;
    track.playbackRate = 2;
    expect(source.playbackRate.value).toBe(2);
    context.currentTime = 6;
    expect(track.currentTime).toBe(8);

    track.currentTime = 30;
    expect(source.stopped).toBe(true);
    source = context.playing()[0]!;
    expect(source.startOffset).toBe(30);
    expect(source.playbackRate.value).toBe(2);
    expect(context.audibleGain(source)).toBeCloseTo(0.05);
    expect((context.gains as FakeGain[]).length).toBe(2);
  });

  it("logs itself only when a browser scenario opts in", async () => {
    const log: unknown[] = [];
    (globalThis as { __DIB_MUSIC_TRACK_LOG__?: unknown[] }).__DIB_MUSIC_TRACK_LOG__ = log;
    try {
      const { track } = setup();
      expect(log).toEqual([track]);
    } finally {
      delete (globalThis as { __DIB_MUSIC_TRACK_LOG__?: unknown[] }).__DIB_MUSIC_TRACK_LOG__;
    }
    await settle();
  });
});
