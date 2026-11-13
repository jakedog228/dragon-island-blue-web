import { describe, expect, it } from "vitest";
import { classifyDomainError } from "../src/index.js";

describe("domain error classification", () => {
  it("reports funds only for wallet words, never for a monster or method named after a currency", () => {
    expect(classifyDomainError(new Error("Store: insufficient gold")).code).toBe("INSUFFICIENT_FUNDS");
    expect(classifyDomainError(new Error("cannot afford this")).code).toBe("INSUFFICIENT_FUNDS");
    expect(classifyDomainError(new Error("not enough silver")).code).toBe("INSUFFICIENT_FUNDS");
    // These all used to become INSUFFICIENT_FUNDS, so the browser showed Cannot Afford for them.
    expect(classifyDomainError(new Error("party member GoldDragon is not in the batting order")).code).toBe("ACTION_NOT_ALLOWED");
    expect(classifyDomainError(new Error("GoldLion cannot evolve yet")).code).toBe("ACTION_NOT_ALLOWED");
    expect(classifyDomainError(new Error("BattleCore.applyExternalSilverDebit: 250 exceeds wallet 242")).code)
      .toBe("ACTION_NOT_ALLOWED");
  });
});
