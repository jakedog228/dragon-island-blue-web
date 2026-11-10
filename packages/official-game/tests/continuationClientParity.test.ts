import { describe, expect, it } from "vitest";
import {
  continuationAllowsCommand, CurrentGameCommandV1Schema, GAME_COMMAND_TYPES_V1,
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
const commands = CurrentGameCommandV1Schema.options.map(schema => schema.parse(Object.fromEntries(
  Object.keys(schema.shape).map(key => [key, key === "type" ? schema.shape.type.value : sample[key]]),
)));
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
    expect(commands.map(c => c.type).sort()).toEqual([...GAME_COMMAND_TYPES_V1].sort());
  });
  for (const egg of eggs) {
    it(`agrees for every command during ${egg.phase} (${egg.remainingRepeats} repeats)`, () => {
      const { schemaVersion: _schema, phase, ...fields } = egg;
      const decision = { type: types[phase], ...fields } as DecisionViewV1;
      const state = { pendingEgg: egg };
      OfficialEggContinuationV1Schema.parse(egg);
      const before = structuredClone(state);
      for (const command of commands) {
        let admitted = true;
        try { assertOfficialGameV12CommandAdmitted(state, command); } catch { admitted = false; }
        expect(continuationAllowsCommand(decision, command), command.type).toBe(admitted);
      }
      expect(state).toEqual(before);
    });
  }
  it.each([false, true])("matches defeat eligibility and battle identity (Save Me: %s)", canSaveMe => {
    const pendingDefeat: OfficialDefeatDecisionV1 = {
      schemaVersion: 1, kind: "defeat", battleId: "battle", decisionId: "decision", canSaveMe,
    };
    const decision: DecisionViewV1 = { type: "battle.defeatRecovery", battleId: "battle", decisionId: "decision", canSaveMe };
    const candidates = [...commands, ...["battle", "foreign"].flatMap(battleId =>
      (["return", "saveMe"] as const).map(recovery => ({ type: "battle.resolveDefeat", battleId, recovery } as const)))];
    for (const command of candidates) {
      const intent = CurrentGameCommandV1Schema.parse(command);
      let admitted = true;
      try { assertOfficialGameV12CommandAdmitted({ pendingDefeat }, intent); } catch { admitted = false; }
      expect(continuationAllowsCommand(decision, intent), JSON.stringify(intent)).toBe(admitted);
    }
  });
});
