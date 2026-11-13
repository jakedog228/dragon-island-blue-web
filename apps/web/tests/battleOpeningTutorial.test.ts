import { describe, expect, it, vi } from "vitest";
import type { PresentationEventV1 } from "@dib/game-protocol";
import { BattleNode } from "../src/battle/battleNode.js";
import { committedBattleTutorials } from "../src/authority/officialBattleTutorials.js";
import { BATTLE_CHECK_TUTORIAL_IMAGES } from "../src/ui/plotGameFlowMath.js";

vi.hoisted(() => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { userAgent: "vitest", platform: "Win32" },
  });
});

interface Harness {
  readonly presented: Array<readonly [string, readonly string[], string]>;
  readonly claimed: string[];
  run(): Promise<void>;
}

/**
 * Runs the real `presentInitialTutorials` against a receiver whose presentation and network seams
 * are recorded, so the test sees WHICH `checkTutorials` event a BattleNode picks and whether it
 * claims it itself.
 */
function harness(options: {
  readonly authority?: { readonly openingTutorial?: string };
  readonly flags?: readonly string[];
}): Harness {
  const presented: Array<readonly [string, readonly string[], string]> = [];
  const claimed: string[] = [];
  const flags = new Set(options.flags ?? []);
  const node = Object.create(BattleNode.prototype) as Record<string, unknown>;
  Object.assign(node, {
    lifecycle: { disposed: false },
    sleep: async () => undefined,
    profile: { hasTutorialFlag: (flag: string) => flags.has(flag) },
    authority: options.authority === undefined ? undefined : {
      ...options.authority,
      claimTutorialFlag: async (flag: string) => { claimed.push(flag); },
    },
    presentPlotTutorial: async (key: string, images: readonly string[], ownership: string) => {
      presented.push([key, images, ownership]);
    },
  });
  const run = (BattleNode.prototype as unknown as {
    presentInitialTutorials(this: unknown): Promise<void>;
  }).presentInitialTutorials;
  return { presented, claimed, run: () => run.call(node) };
}

describe("BattleNode checkTutorials event", () => {
  it("Official: presents exactly the event the authority committed with the battle", async () => {
    // The committed claim may already sit in the retained profile (a dungeon move adopts the
    // projection before the battle mounts); the BattleNode must still present it.
    const adopted = harness({ authority: { openingTutorial: "Tutorial0" }, flags: ["Tutorial0"] });
    await adopted.run();
    expect(adopted.presented).toEqual([["Tutorial0", BATTLE_CHECK_TUTORIAL_IMAGES.Tutorial0, "committed"]]);
    const second = harness({ authority: { openingTutorial: "Tutorial1" }, flags: ["Tutorial0"] });
    await second.run();
    expect(second.presented).toEqual([["Tutorial1", BATTLE_CHECK_TUTORIAL_IMAGES.Tutorial1, "committed"]]);
  });

  it("Official: presents nothing when the authority committed nothing, whatever local flags say", async () => {
    const none = harness({ authority: {}, flags: [] });
    await none.run();
    expect(none.presented).toEqual([]);
    expect(none.claimed).toEqual([]);
  });

  it("Official: refuses an event key it cannot present", async () => {
    await expect(harness({ authority: { openingTutorial: "Tutorial9" } }).run())
      .rejects.toThrow(/unknown battle tutorial Tutorial9/);
  });

  it("Offline: picks Tutorial0, then Tutorial1, from the profile and claims it itself", async () => {
    const first = harness({ flags: [] });
    await first.run();
    expect(first.presented).toEqual([["Tutorial0", BATTLE_CHECK_TUTORIAL_IMAGES.Tutorial0, "claim"]]);
    const second = harness({ flags: ["Tutorial0"] });
    await second.run();
    expect(second.presented).toEqual([["Tutorial1", BATTLE_CHECK_TUTORIAL_IMAGES.Tutorial1, "claim"]]);
    const later = harness({ flags: ["Tutorial0", "Tutorial1"] });
    await later.run();
    expect(later.presented).toEqual([]);
  });
});

describe("committedBattleTutorials", () => {
  const event = (value: Record<string, unknown>) => ({ seq: 1, ...value }) as unknown as PresentationEventV1;

  it("pairs each battle.started with the checkTutorials claim committed right after it", () => {
    expect(committedBattleTutorials([
      event({ type: "battle.started", battleId: "battle-2" }),
      event({ type: "player.tutorialFlagClaimed", flag: "Tutorial0" }),
      event({ type: "battle.damage", battleId: "battle-2", sourceId: "a", targetId: "b", amount: 3, hpAfter: 0 }),
    ])).toEqual([["battle-2", "Tutorial0"]]);
  });

  it("ignores unrelated claims and claims that do not immediately follow construction", () => {
    expect(committedBattleTutorials([
      event({ type: "player.tutorialFlagClaimed", flag: "Tutorial0" }),
      event({ type: "battle.started", battleId: "battle-3" }),
      event({ type: "player.tutorialFlagClaimed", flag: "NotYourTurn1" }),
      event({ type: "battle.started", battleId: "battle-4" }),
      event({ type: "battle.ended", battleId: "battle-4", outcome: "defeat" }),
      event({ type: "player.tutorialFlagClaimed", flag: "Tutorial1" }),
    ])).toEqual([]);
  });
});
