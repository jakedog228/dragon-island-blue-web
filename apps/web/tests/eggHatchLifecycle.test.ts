import { Container, Ticker } from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import { EggHatchFlow, type EggHatchFlowOptions } from "../src/world/eggHatchFlow.js";
import type { EggHatchSpin } from "../src/world/eggHatchSession.js";
import { PopupHost } from "../src/ui/popup.js";
import * as hatchPopup from "../src/ui/monsterHatchPopup.js";

vi.hoisted(() => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true, value: { userAgent: "vitest" },
  });
});

function fixture() {
  const lifetime = new AbortController();
  const ticker = new Ticker();
  const parent = new Container();
  const session = {
    entry: { phase: "spin" }, begin: vi.fn(), resolve: vi.fn(),
    finish: vi.fn(), repeat: vi.fn(), settlesAtPresentation: false,
  };
  const opts = {
    kind: "silver", parent, owner: {}, signal: lifetime.signal, ticker, session,
    player: { profile: { heroLevel: 1 }, party: {} },
  } as unknown as EggHatchFlowOptions;
  return { lifetime, ticker, parent, session, opts };
}

describe("Egg presentation lifetime", () => {
  it.each([false, true])("forced scene retirement never answers the finish question (retired=%s)", async retired => {
    const s = fixture();
    Object.assign(s.session, {
      entry: { phase: "repeat", settledPrize: { kind: "monster", shortType: "Wolf", level: 1 },
        resolution: { kind: "keep" } },
      canRepeat: () => false, repeatCost: () => 0,
    });
    let popup!: hatchPopup.MonsterHatchPopupOptions;
    const build = vi.spyOn(hatchPopup, "buildMonsterHatchMessageContent").mockReturnValue(new Container());
    const show = vi.spyOn(hatchPopup, "showMonsterHatchPopup").mockImplementation(async (_env, opts) => {
      popup = opts;
      return {} as never;
    });
    try {
      const flow = await EggHatchFlow.show({ ...s.opts, game: { strings: {
        SpinFinishedMessageFormatKey: "%@", SpinFinishedTitleKey: "Finished", OkButtonKey: "Ok",
      } } as unknown as EggHatchFlowOptions["game"] });
      expect(popup.canDismiss?.()).toBe(false);
      if (retired) s.lifetime.abort();
      popup.onDismiss?.();
      await flow.finished;
      expect(s.session.finish).toHaveBeenCalledTimes(retired ? 0 : 1);
    } finally {
      build.mockRestore(); show.mockRestore(); s.lifetime.abort(); s.ticker.destroy();
    }
  });

  it("retires an in-flight begin before ticker destruction and never mounts its late reel", async () => {
    const s = fixture();
    let resolve!: (spin: EggHatchSpin) => void;
    s.session.begin.mockReturnValue(new Promise<EggHatchSpin>(done => { resolve = done; }));
    const showing = EggHatchFlow.show(s.opts);
    expect(s.session.begin).toHaveBeenCalledOnce();
    s.lifetime.abort();
    s.ticker.destroy();
    // No game/assets are supplied: accessing the stale spin would fail this test.
    resolve({} as EggHatchSpin);
    const flow = await showing;
    await flow.finished;
    expect(s.parent.children.every(child => child instanceof PopupHost)).toBe(true);
    expect(PopupHost.for(s.parent).debugState.depth).toBe(0);
    expect(() => flow.dispose()).not.toThrow();
  });

  it("does not start a command when its owner was already retired", async () => {
    const s = fixture();
    s.lifetime.abort();
    s.ticker.destroy();
    s.parent.destroy({ children: true });
    const flow = await EggHatchFlow.show(s.opts);
    await flow.finished;
    expect(s.session.begin).not.toHaveBeenCalled();
  });

  it("does not mirror a late award or touch a destroyed ticker on a late rejection", async () => {
    const s = fixture();
    let resolve!: (result: { joinedInstanceId: string }) => void;
    s.session.resolve.mockReturnValue(new Promise(done => { resolve = done; }));
    const flow = Reflect.construct(EggHatchFlow, [s.opts]) as Pick<EggHatchFlow, "finished"> & {
      settleKeep(apply: () => void): Promise<unknown>;
      fail(error: unknown): void;
    };
    const apply = vi.fn();
    const settling = flow.settleKeep(apply);
    s.lifetime.abort();
    s.ticker.destroy();
    resolve({ joinedInstanceId: "already-committed" });
    await settling;
    expect(apply).not.toHaveBeenCalled();
    expect(PopupHost.for(s.parent).isOwnerCancelled(flow)).toBe(true);
    expect(() => flow.fail(new Error("late stale response"))).not.toThrow();
    await flow.finished;
  });
});
