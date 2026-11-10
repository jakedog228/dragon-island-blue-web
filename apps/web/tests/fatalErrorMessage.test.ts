import { describe, expect, it } from "vitest";
import { RemoteGameAuthorityError } from "../src/authority/gameAuthorityClient.js";
import { fatalErrorMessage } from "../src/startup/fatalErrorMessage.js";

describe("startup failure attribution", () => {
  it("identifies a refused online continuation without blaming the player's archive", () => {
    const error = new RemoteGameAuthorityError("ACTION_NOT_ALLOWED",
      "pending Egg phase awaiting-prize-resolution requires its phase-valid egg command", false);
    const message = fatalErrorMessage(error, "content");
    expect(message.heading).toBe("Online game could not continue");
    expect(message.guidance).toContain("reconnect to your saved progress");
    expect(message.guidance).not.toContain("another archive");
  });
  it("preserves actual archive failures and Offline save recovery guidance", () => {
    expect(fatalErrorMessage(new Error("missing asset"), "content").heading)
      .toBe("Local content cannot start");
    expect(fatalErrorMessage(new Error("bad save"), "save").guidance)
      .toContain("export or roll back the save");
  });
});
