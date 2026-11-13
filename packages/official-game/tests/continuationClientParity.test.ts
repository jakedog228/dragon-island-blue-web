import { describe, expect, it } from "vitest";
import {
  continuationAllowsCommand, CurrentGameCommandV1Schema, CURRENCY_HANDOFF_STOCK_IDS, GAME_COMMAND_TYPES_V1,
  NOT_YOUR_TURN_TUTORIAL_FLAGS,
  OfficialEggContinuationV1Schema,
  type DecisionViewV1, type OfficialEggContinuationV1, type OfficialDefeatDecisionV1,
} from "@dib/game-protocol";
import { assertOfficialGameV12CommandAdmitted } from "../src/index.js";

// Generate one schema-valid intent for EVERY wire command, including future additions. New
// fields require an explicit harmless sample; new commands cannot silently escape this matrix.
const sample: Record<string, unknown> = {
  starterElement: "Fire", targetPoiId: "field", townId: "town", destinationTownId: "town",
  zoneId: "zone", battleId: "battle", actorId: "actor", slot: "usable0", targetIds: ["target"],
  targetId: "target", cardLevel: 1, recovery: "return", shortType: "FireCub", roomId: "room",
  floor: 1, treasureId: "treasure", activeInstanceIds: ["actor"], resultTypeId: "result",
  firstInstanceId: "first", secondInstanceId: "second", instanceId: "actor", stoneId: "stone",
  flag: "flag", dialogId: "dialog", itemId: "item", stat: "Attack", stockId: "stock", quantity: 1,
  goalId: "goal", heldFrames: 100, resolution: { kind: "keep" }, questId: "quest", eventId: "event",
  choiceId: "choice",
};
const commands = [
  ...CurrentGameCommandV1Schema.options.map(schema => schema.parse(Object.fromEntries(
    Object.keys(schema.shape).map(key => [key, key === "type" ? schema.shape.type.value : sample[key]]),
  ))),
  // v28: the Cannot Afford Store handoff's Currency exchanges, plus ordinary Store stock that is
  // never admitted during an exclusive decision.
  ...[...CURRENCY_HANDOFF_STOCK_IDS, "card-1", "iap-gold-1"].map(stockId =>
    CurrentGameCommandV1Schema.parse({ type: "store.purchase", stockId, quantity: 1 })),
  // v29: NOT YOUR TURN claims, plus battle/other tutorial flags that stay exclusive.
  ...[...NOT_YOUR_TURN_TUTORIAL_FLAGS, "NotYourTurn7", "Tutorial0", "Tutorial1", "Tutorial2"].map(flag =>
    CurrentGameCommandV1Schema.parse({ type: "player.claimTutorialFlag", flag })),
];
const ruleSets = [
  {}, { currencyHandoffExchanges: true }, { currencyHandoffExchanges: true, notYourTurnClaims: true },
] as const;
const prize = { kind: "gold", amount: 1 } as const;
const common = { schemaVersion: 1, continuationId: "continuation", decisionId: "decision",
  kind: "silver", origin: "collection", remainingRepeats: 1 } as const;
const spinning = { ...common, phase: "spinning" as const, providers: [prize], reel: [prize],
  previewMonsterShortTypes: [] };
const eggs: OfficialEggContinuationV1[] = [
  { ...common, phase: "awaiting-spin" }, spinning,
  { ...spinning, phase: "awaiting-prize-resolution", landedPrize: prize,
    finalReelState: { elapsedSeconds: 2, index: 0, speed: 0, friction: 0, centerIndex: 0, stopped: true } },
  ...([0, 1] as const).map(remainingRepeats => ({ ...common, phase: "awaiting-repeat-or-finish" as const,
    remainingRepeats, settledPrize: prize, resolution: { kind: "keep" as const } })),
];
const types = {
  "awaiting-spin": "egg.awaitingSpin", spinning: "egg.spinning",
  "awaiting-prize-resolution": "egg.awaitingPrizeResolution",
  "awaiting-repeat-or-finish": "egg.awaitingRepeatOrFinish",
} as const;

describe("client exclusive-decision policy versus immutable server admission", () => {
  it("covers the entire current wire vocabulary", () => {
    expect([...new Set(commands.map(c => c.type))].sort()).toEqual([...GAME_COMMAND_TYPES_V1].sort());
  });
  for (const rules of ruleSets) for (const egg of eggs) {
    it(`agrees for every command during ${egg.phase} (${egg.remainingRepeats} repeats, ${JSON.stringify(rules)})`, () => {
      const { schemaVersion: _schema, phase, ...fields } = egg;
      const decision = { type: types[phase], ...fields } as DecisionViewV1;
      const state = { pendingEgg: egg };
      OfficialEggContinuationV1Schema.parse(egg);
      const before = structuredClone(state);
      for (const command of commands) {
        let admitted = true;
        try { assertOfficialGameV12CommandAdmitted(state, command, rules); } catch { admitted = false; }
        expect(continuationAllowsCommand(decision, command, rules), JSON.stringify(command)).toBe(admitted);
      }
      expect(state).toEqual(before);
    });
  }
  it("admits the handoff exchange only for a repeat-eligible Egg or a Save Me offer, and only under v28 rules", () => {
    const exchange = CurrentGameCommandV1Schema.parse({ type: "store.purchase", stockId: "silver-500", quantity: 1 });
    const repeatable = eggs.find(egg => egg.phase === "awaiting-repeat-or-finish" && egg.remainingRepeats === 1)!;
    const { schemaVersion: _schema, phase: _phase, ...fields } = repeatable;
    const decision = { type: "egg.awaitingRepeatOrFinish", ...fields } as DecisionViewV1;
    expect(continuationAllowsCommand(decision, exchange)).toBe(false);
    expect(continuationAllowsCommand(decision, exchange, { currencyHandoffExchanges: true })).toBe(true);
    for (const canSaveMe of [false, true]) {
      const defeat: DecisionViewV1 = { type: "battle.defeatRecovery", battleId: "battle", decisionId: "decision", canSaveMe };
      expect(continuationAllowsCommand(defeat, exchange, { currencyHandoffExchanges: true })).toBe(canSaveMe);
      expect(continuationAllowsCommand(defeat, exchange)).toBe(false);
    }
  });
  it("admits only the six NOT YOUR TURN claims in every phase, and only under v29 rules", () => {
    const claim = (flag: string) => CurrentGameCommandV1Schema.parse({ type: "player.claimTutorialFlag", flag });
    const decisions: DecisionViewV1[] = [
      { type: "battle.defeatRecovery", battleId: "battle", decisionId: "decision", canSaveMe: false },
      ...eggs.map(({ schemaVersion: _schema, phase, ...fields }) =>
        ({ type: types[phase], ...fields }) as DecisionViewV1),
    ];
    for (const decision of decisions) {
      for (const flag of NOT_YOUR_TURN_TUTORIAL_FLAGS) {
        expect(continuationAllowsCommand(decision, claim(flag), { notYourTurnClaims: true })).toBe(true);
        expect(continuationAllowsCommand(decision, claim(flag))).toBe(false);
      }
      for (const flag of ["NotYourTurn7", "Tutorial0", "Tutorial1", "Tutorial2"]) {
        expect(continuationAllowsCommand(decision, claim(flag), { notYourTurnClaims: true })).toBe(false);
      }
    }
  });
  it.each(ruleSets.flatMap(rules => [false, true].map(canSaveMe => [canSaveMe, rules] as const)))("matches defeat eligibility and battle identity (Save Me: %s, rules %j)", (canSaveMe, rules) => {
    const pendingDefeat: OfficialDefeatDecisionV1 = {
      schemaVersion: 1, kind: "defeat", battleId: "battle", decisionId: "decision", canSaveMe,
    };
    const decision: DecisionViewV1 = { type: "battle.defeatRecovery", battleId: "battle", decisionId: "decision", canSaveMe };
    const candidates = [...commands, ...["battle", "foreign"].flatMap(battleId =>
      (["return", "saveMe"] as const).map(recovery => ({ type: "battle.resolveDefeat", battleId, recovery } as const)))];
    for (const command of candidates) {
      const intent = CurrentGameCommandV1Schema.parse(command);
      let admitted = true;
      try { assertOfficialGameV12CommandAdmitted({ pendingDefeat }, intent, rules); } catch { admitted = false; }
      expect(continuationAllowsCommand(decision, intent, rules), JSON.stringify(intent)).toBe(admitted);
    }
  });
});
