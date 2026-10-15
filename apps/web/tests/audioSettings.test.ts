import { afterEach, describe, expect, it, vi } from "vitest";
import { AudioPlayer, sfxIdentity } from "../src/audio.js";
import { FakeWebAudio, settle, stubWebAudio } from "./fakeWebAudio.js";

describe("AudioPlayer option levels", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("treats source filenames and preloaded manifest stems as the same SFX identity", () => {
    expect(sfxIdentity("click.m4a")).toBe("click");
    expect(sfxIdentity("notAllowed.M4A")).toBe("notAllowed");
    expect(sfxIdentity("Encounter")).toBe("Encounter");
  });

  it("applies source-discrete levels before browser audio is unlocked", () => {
    const audio = new AudioPlayer({ sound: 0.25, music: 0.5 });
    audio.setLevels({ sound: 0.75, music: 0 });
    expect(audio.soundLevel).toBe(0.75);
    expect(audio.musicLevel).toBe(0);
  });

  it("fails loudly on values the original five-button OptionsNode cannot author", () => {
    const audio = new AudioPlayer({ sound: 0.25, music: 0.5 });
    expect(() => audio.setLevels({ sound: 0.3, music: 0.5 })).toThrow(/must be one of/);
  });

  it("shares concurrent SFX fetch/decode work and treats a completed preload as a no-op", async () => {
    const decoded = {} as AudioBuffer;
    const decodeAudioData = vi.fn(async () => decoded);
    class FakeAudioContext {
      decodeAudioData = decodeAudioData;
    }
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(4));
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, arrayBuffer }));
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("fetch", fetchMock);
    const audio = new AudioPlayer({ sound: 1, music: 1 });

    await Promise.all([
      audio.preloadSfx("Encounter.m4a", "blob:first"),
      audio.preloadSfx("Encounter", "blob:first"),
    ]);
    await audio.preloadSfx("Encounter.m4a", "blob:first");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(arrayBuffer).toHaveBeenCalledOnce();
    expect(decodeAudioData).toHaveBeenCalledOnce();
    expect(audio.hasSfx("Encounter.m4a")).toBe(true);
  });

  it("resumes the remembered category with one RNG draw after Casino, including a prior request", () => {
    const audio = new AudioPlayer({ sound: 0, music: 0 });
    const draws: number[] = [];
    const play = vi.fn((count: number, loop: boolean) => { draws.push(count); });
    audio.requestMusic("Battle", 7, false, play);
    audio.lockMusic("Casino");
    expect(draws).toEqual([7]);
    audio.releaseMusicLock("Other");
    expect(draws).toEqual([7]);
    audio.releaseMusicLock("Casino");
    expect(draws).toEqual([7, 1]);
    expect(play).toHaveBeenLastCalledWith(1, true);
    audio.lockMusic("Casino");
    audio.releaseMusicLock("Casino");
    expect(draws).toEqual([7, 1]);
  });

  it("defers RNG for other categories, retains only the latest, and permits the lock owner", () => {
    const audio = new AudioPlayer({ sound: 0, music: 0 });
    const field = vi.fn();
    const town = vi.fn();
    const casino = vi.fn();
    audio.lockMusic("Casino");
    audio.requestMusic("Field", 1, true, field);
    audio.requestMusic("Town", 1, true, town);
    audio.requestMusic("Casino", 1, true, casino);
    expect(field).not.toHaveBeenCalled();
    expect(town).not.toHaveBeenCalled();
    expect(casino.mock.calls).toEqual([[1, true]]);
    audio.releaseMusicLock("Casino");
    expect(field).not.toHaveBeenCalled();
    expect(town.mock.calls).toEqual([[1, true]]);
    expect(casino).toHaveBeenCalledTimes(1);
  });

  it("plays music from a decoded buffer through the channel gain and applies the slider at once", async () => {
    const context = new FakeWebAudio();
    stubWebAudio(context);
    const audio = new AudioPlayer({ sound: 0.25, music: 0.5 });
    audio.unlock();
    audio.playMusic("blob:field", { loop: true, assetName: "Field1.mp3" });
    await settle();
    const [music] = context.playing();
    expect(music?.loop).toBe(true);
    expect(context.audibleGain(music!)).toBeCloseTo(0.1);
    expect(audio.debugState).toMatchObject({ musicAssetName: "Field1.mp3", musicPaused: false });
    audio.setLevels({ sound: 0.25, music: 0 });
    expect(context.audibleGain(music!)).toBe(0);
    expect(audio.debugState.musicVolume).toBe(0);
    audio.setLevels({ sound: 0.25, music: 1 });
    expect(context.audibleGain(music!)).toBeCloseTo(0.2);
  });

  it("keeps effects audible when a session starts with music at 0, and raises music from there", async () => {
    const context = new FakeWebAudio();
    stubWebAudio(context);
    const audio = new AudioPlayer({ sound: 0.25, music: 0 });
    audio.unlock();
    await audio.preloadSfx("click", "blob:click");
    audio.playMusic("blob:opening", { loop: true, assetName: "Opening1.mp3" });
    await settle();
    const [music] = context.playing();
    expect(context.audibleGain(music!)).toBe(0);
    audio.playSfx("click");
    const click = context.playing().find((source) => source !== music)!;
    expect(context.audibleGain(click)).toBe(0.25);
    audio.setLevels({ sound: 0.25, music: 0.75 });
    expect(context.audibleGain(music!)).toBeCloseTo(0.15);
    expect(context.playing()).toContain(music);
  });

  it("replaces the exclusive track, replays a recent track without decoding it again, and stops", async () => {
    const context = new FakeWebAudio();
    stubWebAudio(context);
    const audio = new AudioPlayer({ sound: 0.25, music: 0.5 });
    audio.unlock();
    audio.playMusic("blob:field", { loop: true, assetName: "Field1.mp3" });
    await settle();
    const field = context.playing()[0]!;
    audio.playMusic("blob:battle", { loop: true, assetName: "Battle1.mp3" });
    await settle();
    expect(field.stopped).toBe(true);
    expect(context.playing()).toHaveLength(1);
    audio.playMusic("blob:field", { loop: true, assetName: "Field1.mp3" });
    await settle();
    expect(context.decodeAudioData).toHaveBeenCalledTimes(2);
    expect(context.playing()).toHaveLength(1);
    audio.stopMusic();
    expect(context.playing()).toHaveLength(0);
    expect(audio.debugState.musicAssetName).toBeNull();
    expect(audio.debugState.musicPaused).toBeNull();
  });

  it("keeps a music asset failure on the current track loud, and retries it on the next play", async () => {
    const context = new FakeWebAudio();
    stubWebAudio(context);
    const queued: VoidFunction[] = [];
    vi.stubGlobal("queueMicrotask", (callback: VoidFunction) => queued.push(callback));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) })));
    const audio = new AudioPlayer({ sound: 0.25, music: 0.5 });
    audio.unlock();
    audio.playMusic("blob:missing", { loop: true });
    await settle();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toThrow("music fetch failed: 404 blob:missing");
    // A superseded track's failure is moot.
    audio.playMusic("blob:missing", { loop: true });
    audio.playMusic("blob:other", { loop: true });
    await settle();
    expect(queued).toHaveLength(2);
  });
});
