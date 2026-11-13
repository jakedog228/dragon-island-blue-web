import { describe, expect, it, vi } from "vitest";
import {
  GAME_PROTOCOL_VERSION,
  OFFICIAL_GAME_V27_SIMULATION_VERSION,
  OFFICIAL_GAME_V28_SIMULATION_VERSION,
  OFFICIAL_GAME_V29_SIMULATION_VERSION,
  type GameCommandEnvelopeV1,
  type GameCommandResultV1,
  type LogicPackDescriptorV1,
  type SlotProjectionV1,
} from "@dib/game-protocol";
import {
  CommandBusyError,
  CommandContinuationRequiredError,
  CommandCoordinator,
  CommandRecoveredBeforeNewIntentError,
  CommandStateResyncedError,
  rejectionRequiresSceneRecovery,
} from "../src/authority/commandCoordinator.js";
import {
  RemoteGameAuthorityError,
  type GameAuthority,
} from "../src/authority/gameAuthorityClient.js";

const pack: LogicPackDescriptorV1 = {
  logicPackId: `logic-v1:${"c".repeat(64)}`,
  simulationVersion: "dib-sim-v1",
  trustTier: "official",
  capabilities: {
    slot: true, world: true, battle: false, capture: false, spirit: false, party: false,
    economy: false, dungeon: false, quests: false, plot: false, tournaments: false,
    commandTypes: ["slot.create", "world.navigate"],
  },
};

function projection(revision: number, poi = "Town"): SlotProjectionV1 {
  return {
    slotId: "slot-1",
    revision,
    logicPackId: pack.logicPackId,
    simulationVersion: pack.simulationVersion,
    trustTier: "official",
    player: {
      heroLevel: 1,
      heroTotalHighestLevels: 1,
      silver: 0,
      gold: 0,
      captureCards: { 1: 0, 2: 0, 3: 0 },
      party: [],
      battingOrderSize: 6,
      battingOrderIds: [],
      ownedSoulStones: [],
      highestCapturedLevels: {},
      learnedCombineRecipes: [],
      tutorialFlags: [],
      catchQuestsDone: [],
      items: {},
      spirit: { energy: 0, savedXp: {}, usedThisTrip: [] },
    },
    location: { kind: "world", worldId: "World_1-1", poiId: poi },
    decision: {
      type: "world.ready",
      decisionId: `decision-${revision}`,
      selectablePoiIds: ["Town", "Forest"],
    },
  };
}

function result(envelope: GameCommandEnvelopeV1): GameCommandResultV1 {
  return {
    protocolVersion: GAME_PROTOCOL_VERSION,
    commandId: envelope.commandId,
    previousRevision: envelope.expectedRevision,
    revision: envelope.expectedRevision + 1,
    eventCursorStart: 1,
    eventCursorEnd: 1,
    events: [{
      seq: 1,
      type: "world.arrived",
      worldId: "World_1-1",
      poiId: "Forest",
      movement: "walk",
      randomDraws: [],
    }],
    projection: projection(envelope.expectedRevision + 1, "Forest"),
    idempotentReplay: false,
  };
}

function authority(
  command: GameAuthority["command"],
  bootstrap: GameAuthority["bootstrap"] = async () => projection(1),
): GameAuthority {
  return {
    trustTier: "official",
    pack,
    slots: [],
    bootstrap,
    command,
    deleteSlot: async () => {},
    refreshSlots: async () => [],
    close: async () => {},
  };
}

describe("CommandCoordinator", () => {
  it("refuses an unrelated intent before acknowledgement/transport and never replays it later", async () => {
    const decision = { type: "egg.awaitingSpin", decisionId: "egg-decision", continuationId: "egg",
      kind: "silver", origin: "collection", remainingRepeats: 1 } as const;
    const send = vi.fn(async (_slot: string, envelope: GameCommandEnvelopeV1) => result(envelope));
    const commandId = vi.fn(() => "egg-start");
    const coordinator = new CommandCoordinator(authority(send), "slot-1",
      { ...projection(1), decision }, { commandId });
    const onIntentAccepted = vi.fn();
    await expect(coordinator.submit({ type: "dungeon.openTreasure", treasureId: "chest" }, { onIntentAccepted }))
      .rejects.toBeInstanceOf(CommandContinuationRequiredError);
    expect(send).not.toHaveBeenCalled();
    expect(commandId).not.toHaveBeenCalled();
    expect(onIntentAccepted).not.toHaveBeenCalled();
    expect(coordinator.pending).toBe(false);
    expect(coordinator.projection.decision).toBe(decision);
    await coordinator.submit({ type: "egg.start" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![1].command).toEqual({ type: "egg.start" });
  });

  it("admits the Cannot Afford Store exchange during Save Me / Egg repeat only on a v28 slot", async () => {
    const saveMe = { type: "battle.defeatRecovery", decisionId: "defeat-decision", battleId: "battle-1",
      canSaveMe: true } as const;
    const exchange = { type: "store.purchase", stockId: "silver-500", quantity: 1 } as const;
    const send = vi.fn(async (_slot: string, envelope: GameCommandEnvelopeV1) => result(envelope));
    const v27 = new CommandCoordinator(authority(send), "slot-1",
      { ...projection(1), simulationVersion: OFFICIAL_GAME_V27_SIMULATION_VERSION, decision: saveMe } as never);
    await expect(v27.submit(exchange)).rejects.toBeInstanceOf(CommandContinuationRequiredError);
    expect(send).not.toHaveBeenCalled();
    const v28 = new CommandCoordinator(authority(send), "slot-1",
      { ...projection(1), simulationVersion: OFFICIAL_GAME_V28_SIMULATION_VERSION, decision: saveMe } as never);
    // Ordinary Store stock stays refused; the exchange carries the pending decision identity.
    await expect(v28.submit({ ...exchange, stockId: "card-1" })).rejects.toBeInstanceOf(CommandContinuationRequiredError);
    await v28.submit(exchange);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![1]).toMatchObject({ expectedDecisionId: "defeat-decision", command: exchange });
  });

  it("admits a NOT YOUR TURN claim during a pending decision only on a v29 slot", async () => {
    const defeat = { type: "battle.defeatRecovery", decisionId: "defeat-decision", battleId: "battle-1",
      canSaveMe: false } as const;
    const claim = { type: "player.claimTutorialFlag", flag: "NotYourTurn1" } as const;
    const send = vi.fn(async (_slot: string, envelope: GameCommandEnvelopeV1) => result(envelope));
    const v28 = new CommandCoordinator(authority(send), "slot-1",
      { ...projection(1), simulationVersion: OFFICIAL_GAME_V28_SIMULATION_VERSION, decision: defeat } as never);
    await expect(v28.submit(claim)).rejects.toBeInstanceOf(CommandContinuationRequiredError);
    expect(send).not.toHaveBeenCalled();
    const v29 = new CommandCoordinator(authority(send), "slot-1",
      { ...projection(1), simulationVersion: OFFICIAL_GAME_V29_SIMULATION_VERSION, decision: defeat } as never);
    // Any other tutorial flag stays exclusive; v29 keeps v28's exchange admission.
    await expect(v29.submit({ ...claim, flag: "Tutorial0" })).rejects.toBeInstanceOf(CommandContinuationRequiredError);
    await v29.submit(claim);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![1]).toMatchObject({ expectedDecisionId: "defeat-decision", command: claim });
  });

  it("recovers an uncertain command before a startup resync and clears a definitive refusal", async () => {
    let reachable = false;
    const seen: GameCommandEnvelopeV1[] = [];
    const coordinator = new CommandCoordinator(authority(async (_slot, envelope) => {
      seen.push(envelope);
      if (!reachable) throw new RemoteGameAuthorityError("INTERNAL", "offline", true);
      return result(envelope);
    }, async () => projection(2, "Forest")), "slot-1", projection(1), { retryAttempts: 0 });
    await expect(coordinator.submit({ type: "world.navigate", targetPoiId: "Forest" })).rejects.toMatchObject({ retryable: true });
    reachable = true;
    expect((await coordinator.resync()).revision).toBe(2);
    expect(seen[1]).toEqual(seen[0]);
    expect(coordinator.pending).toBe(false);

    let code: "INTERNAL" | "ACTION_NOT_ALLOWED" = "INTERNAL";
    const refused = new CommandCoordinator(authority(async () => {
      throw new RemoteGameAuthorityError(code, "refused", code === "INTERNAL");
    }), "slot-1", projection(1), { retryAttempts: 0 });
    await expect(refused.submit({ type: "world.navigate", targetPoiId: "Forest" })).rejects.toMatchObject({ retryable: true });
    code = "ACTION_NOT_ALLOWED";
    await expect(refused.recoverPending()).rejects.toMatchObject({ retryable: false });
    expect(refused.pending).toBe(false);
  });

  it("notifies the scene after conflict adoption and after the writer lock is released", async () => {
    const coordinator = new CommandCoordinator(authority(async () => {
      throw new RemoteGameAuthorityError("REVISION_CONFLICT", "another tab committed", false);
    }, async () => projection(2, "Forest")), "slot-1", projection(1));
    const reconciled = vi.fn(() => {
      expect(coordinator.projection.revision).toBe(2);
      expect(coordinator.pending).toBe(false);
    });
    coordinator.subscribeReconciliation(reconciled);
    await expect(coordinator.submit({ type: "world.navigate", targetPoiId: "Forest" })).rejects.toBeInstanceOf(CommandStateResyncedError);
    expect(reconciled).toHaveBeenCalledOnce();
  });

  it("acknowledges reversible input before waiting for the network", async () => {
    let release!: (value: GameCommandResultV1) => void;
    const response = new Promise<GameCommandResultV1>((resolve) => { release = resolve; });
    let captured!: GameCommandEnvelopeV1;
    const coordinator = new CommandCoordinator(authority(async (_slot, envelope) => {
      captured = envelope;
      return response;
    }), "slot-1", projection(1), { commandId: () => "command_nav_forest_1" });
    const order: string[] = [];
    const submitted = coordinator.submit(
      { type: "world.navigate", targetPoiId: "Forest" },
      { onIntentAccepted: () => { order.push("feedback"); } },
    );
    order.push("returned");
    expect(order).toEqual(["feedback", "returned"]);
    expect(coordinator.pending).toBe(true);
    release(result(captured));
    await submitted;
    expect(coordinator.projection.location).toMatchObject({ poiId: "Forest" });
    expect(coordinator.pending).toBe(false);
  });

  it("retries a lost response with the exact same command envelope", async () => {
    const seen: GameCommandEnvelopeV1[] = [];
    const coordinator = new CommandCoordinator(authority(async (_slot, envelope) => {
      seen.push(envelope);
      if (seen.length === 1) throw new RemoteGameAuthorityError("INTERNAL", "socket reset", true);
      return { ...result(envelope), idempotentReplay: true };
    }), "slot-1", projection(1), {
      commandId: () => "command_nav_forest_1",
      retryAttempts: 1,
    });
    await coordinator.submit({ type: "world.navigate", targetPoiId: "Forest" });
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual(seen[0]);
  });

  it("reconstructs a rejected scene only from fresh authority state", async () => {
    const command = vi.fn();
    const coordinator = new CommandCoordinator(authority(command, async () => projection(3, "Town")), "slot-1", projection(1));
    const reconciled = vi.fn(() => {
      expect(coordinator.pending).toBe(false);
      expect(coordinator.projection.revision).toBe(3);
    });
    coordinator.subscribeReconciliation(reconciled);
    await expect(coordinator.recoverScene(new RemoteGameAuthorityError("ACTION_NOT_ALLOWED", "rejected", false)))
      .rejects.toBeInstanceOf(CommandStateResyncedError);
    expect(reconciled).toHaveBeenCalledOnce();
    expect(command).not.toHaveBeenCalled();
  });

  it("leaves an unaffordable capture card, Save Me, or Egg repeat to its owner's Cannot Afford flow", () => {
    // Playtest report: tapping the 250-silver card with 242 silver showed "The server rejected
    // this action" because the shell converted the typed refusal into a scene restore.
    const funds = new RemoteGameAuthorityError("INSUFFICIENT_FUNDS", "cannot afford this capture card", false);
    const capture = {
      type: "battle.attemptCapture", battleId: "battle-1", actorId: "a", targetId: "t", cardLevel: 2,
    } as const;
    const saveMe = { type: "battle.resolveDefeat", battleId: "battle-1", recovery: "saveMe" } as const;
    expect(rejectionRequiresSceneRecovery(capture, funds)).toBe(false);
    expect(rejectionRequiresSceneRecovery(saveMe, funds)).toBe(false);
    expect(rejectionRequiresSceneRecovery({ type: "egg.repeat" }, funds)).toBe(false);

    // Every other non-retryable Battle/Egg refusal still ends the presentation coroutine.
    const notAllowed = new RemoteGameAuthorityError("ACTION_NOT_ALLOWED", "capture target is not available", false);
    expect(rejectionRequiresSceneRecovery(capture, notAllowed)).toBe(true);
    expect(rejectionRequiresSceneRecovery(
      { type: "battle.delay", battleId: "battle-1", actorId: "a" }, funds)).toBe(true);
    expect(rejectionRequiresSceneRecovery({ type: "egg.finish" }, funds)).toBe(true);
    expect(rejectionRequiresSceneRecovery({ type: "egg.repeat" }, notAllowed)).toBe(true);
    expect(rejectionRequiresSceneRecovery(
      capture, new CommandContinuationRequiredError("battle.attemptCapture", projection(1).decision))).toBe(true);

    // Retryable transport failures and non-scene commands are not scene recoveries.
    expect(rejectionRequiresSceneRecovery(capture, new RemoteGameAuthorityError("INTERNAL", "down", true))).toBe(false);
    expect(rejectionRequiresSceneRecovery({ type: "world.navigate", targetPoiId: "Forest" }, notAllowed)).toBe(false);
    expect(rejectionRequiresSceneRecovery(capture, new Error("local"))).toBe(false);
  });

  it("rejects a second mutation while one is pending", async () => {
    let release!: (value: GameCommandResultV1) => void;
    let captured!: GameCommandEnvelopeV1;
    const response = new Promise<GameCommandResultV1>((resolve) => { release = resolve; });
    const coordinator = new CommandCoordinator(authority(async (_slot, envelope) => {
      captured = envelope;
      return response;
    }), "slot-1", projection(1), { commandId: () => "command_nav_forest_1" });
    const first = coordinator.submit({ type: "world.navigate", targetPoiId: "Forest" });
    await expect(coordinator.submit({ type: "world.navigate", targetPoiId: "Town" }))
      .rejects.toBeInstanceOf(CommandBusyError);
    release(result(captured));
    await first;
  });

  it("never fabricates a commit after a rejected command", async () => {
    const committed = vi.fn();
    const rejected = vi.fn();
    const coordinator = new CommandCoordinator(authority(
      async () => {
        throw new RemoteGameAuthorityError("DECISION_STALE", "stale", false, 2);
      },
      async () => projection(2, "Forest"),
    ), "slot-1", projection(1), { commandId: () => "command_nav_forest_1" });
    await expect(coordinator.submit(
      { type: "world.navigate", targetPoiId: "Forest" },
      { onCommitted: committed, onRejected: rejected },
    )).rejects.toBeInstanceOf(CommandStateResyncedError);
    expect(committed).not.toHaveBeenCalled();
    expect(rejected).toHaveBeenCalledOnce();
    expect(coordinator.projection.revision).toBe(2);
  });

  it("recovers an uncertain response before admitting a new intent", async () => {
    const seen: GameCommandEnvelopeV1[] = [];
    let reachable = false;
    const coordinator = new CommandCoordinator(authority(async (_slot, envelope) => {
      seen.push(envelope);
      if (!reachable) throw new RemoteGameAuthorityError("INTERNAL", "offline", true);
      return { ...result(envelope), idempotentReplay: true };
    }), "slot-1", projection(1), {
      commandId: () => "command_nav_forest_1",
      retryAttempts: 0,
    });
    await expect(coordinator.submit({ type: "world.navigate", targetPoiId: "Forest" }))
      .rejects.toMatchObject({ retryable: true });
    expect(coordinator.pending).toBe(true);
    await expect(coordinator.submit({ type: "world.navigate", targetPoiId: "Town" }))
      .rejects.toMatchObject({ retryable: true });
    reachable = true;
    await expect(coordinator.submit({ type: "world.navigate", targetPoiId: "Town" }))
      .rejects.toBeInstanceOf(CommandRecoveredBeforeNewIntentError);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
    expect(coordinator.pending).toBe(false);
    expect(coordinator.projection.revision).toBe(2);
  });
});
