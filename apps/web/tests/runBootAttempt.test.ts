import { describe, expect, it, vi } from "vitest";
import { runBootAttempt } from "../src/startup/runBootAttempt.js";
import { CommandStateResyncedError } from "../src/authority/commandCoordinator.js";
import { RemoteGameAuthorityError } from "../src/authority/gameAuthorityClient.js";

describe("boot failure ownership", () => {
  it("does not dispose the retained archive or show a fatal panel over a scheduled recovery boot", async () => {
    const archive = { dispose: vi.fn() };
    const fatal = vi.fn();
    const error = new CommandStateResyncedError(new RemoteGameAuthorityError("DECISION_STALE", "changed", false));
    await runBootAttempt(async () => { throw error; }, async failure => { archive.dispose(); fatal(failure); });
    expect(archive.dispose).not.toHaveBeenCalled();
    expect(fatal).not.toHaveBeenCalled();
  });
  it("still delivers real failures once to the archive/save recovery owner", async () => {
    const error = new Error("missing required content");
    const failure = vi.fn(async () => {});
    await runBootAttempt(async () => { throw error; }, failure);
    expect(failure).toHaveBeenCalledOnce();
    expect(failure).toHaveBeenCalledWith(error);
  });
});
