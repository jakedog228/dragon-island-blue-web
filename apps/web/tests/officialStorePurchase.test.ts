import { describe, expect, it } from "vitest";
import { sourceStoreStock } from "@dib/player-domain";
import type { InstalledCommandResult } from "../src/authority/gameAuthorityClient.js";
import { PlayerProfile } from "../src/player/playerProfile.js";
import {
  committedStorePurchase,
  mirrorCommittedStorePurchase,
} from "../src/player/officialStorePurchase.js";

function profile(silver: number, gold: number): PlayerProfile {
  return new PlayerProfile({
    heroLevel: 30,
    monsterPartyLevels: [50],
    silver,
    gold,
    captureCards: { 1: 0, 2: 0, 3: 0 },
  });
}

function committed(event: Record<string, unknown>): InstalledCommandResult {
  return { events: [{ seq: 1, type: "store.purchased", randomDraws: [], receivedItems: [], ...event }] } as never;
}

describe("Official Store purchase mirror", () => {
  it("mirrors a committed Silver exchange exactly as the offline checkout settles it", () => {
    const stock = sourceStoreStock("silver-500");
    const purchase = committedStorePurchase(stock, committed({
      stockId: "silver-500", quantity: 2, currency: "gold", spent: 20, balance: 97,
    }));
    const p = profile(242, 117);
    mirrorCommittedStorePurchase(p, stock, purchase);
    expect(p.snapshot()).toMatchObject({ silver: 1242, gold: 97 });
  });

  it("fails loudly when the retained wallet disagrees with the committed balance", () => {
    const stock = sourceStoreStock("silver-500");
    const purchase = committedStorePurchase(stock, committed({
      stockId: "silver-500", quantity: 1, currency: "gold", spent: 10, balance: 50,
    }));
    expect(() => mirrorCommittedStorePurchase(profile(242, 117), stock, purchase))
      .toThrow(/balance disagrees/);
    expect(() => mirrorCommittedStorePurchase(profile(242, 5), stock, purchase))
      .toThrow(/disagrees with the Store purchase/);
  });

  it("refuses a result that omits the committed checkout for the selected stock", () => {
    expect(() => committedStorePurchase(sourceStoreStock("silver-500"), committed({
      stockId: "silver-5000", quantity: 1, currency: "gold", spent: 80, balance: 37,
    }))).toThrow(/omitted its committed result/);
  });
});
