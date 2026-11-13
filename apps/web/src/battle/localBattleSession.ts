import { BattleSession, type BattleEvent, type Rng, type TeamMemberSetup } from "@dib/engine";
import type { GameData } from "@dib/gamedata";
import type { BattlePlayerProfile, CaptureCardSpendResult } from "@dib/player-domain";

/** Construct browser-local authority with the same durable wallet that native
 * `SpendSilverAbilityComponent` reads through `UserSavedData`. */
export function createLocalBattleSession(
  data: GameData,
  teams: [TeamMemberSetup[], TeamMemberSetup[]],
  rng: Rng,
  profile: Pick<BattlePlayerProfile, "snapshot">,
  options: { readonly blockCapture?: boolean } = {},
): BattleSession {
  return new BattleSession(data, teams, rng, {
    silver: profile.snapshot().silver,
    ...(options.blockCapture === undefined ? {} : { blockCapture: options.blockCapture }),
  });
}

/** Keep a local session's mirror aligned when capture-card auto-purchase spends the same silver
 * wallet outside BattleCore. Owned cards and gold purchases do not touch the silver mirror. */
export function mirrorLocalCapturePurchaseToBattleWallet(
  session: Pick<BattleSession, "applyExternalSilverDebit">,
  spent: CaptureCardSpendResult,
): void {
  if (
    spent.ok &&
    spent.source === "purchased" &&
    spent.cost?.currency === "silver"
  ) {
    session.applyExternalSilverDebit(spent.cost.amount);
  }
}

/**
 * Native has one `UserSavedData` wallet, so silver bought in the Cannot Afford Store handoff
 * (a Currency Silver exchange) is spendable by the open battle at once. `silverBeforeStore` is the
 * profile wallet when the handoff opened; only the Store can change it while it is open, and only
 * by adding silver. Credit exactly that gain, then require the battle copy to equal the profile
 * wallet again, as it does at every player decision. Official v28 commits the identical
 * `externalSilverCredit` to its replay; this keeps the presentation session in step with it.
 */
export function creditStoreHandoffSilverToBattleWallet(
  session: Pick<BattleSession, "silver" | "applyExternalSilverCredit">,
  profile: Pick<BattlePlayerProfile, "snapshot">,
  silverBeforeStore: number,
): number {
  const gained = profile.snapshot().silver - silverBeforeStore;
  if (!Number.isSafeInteger(gained) || gained < 0) {
    throw new Error(`Store handoff changed the shared silver wallet by ${gained}`);
  }
  if (gained > 0) session.applyExternalSilverCredit(gained);
  if (session.silver !== profile.snapshot().silver) {
    throw new Error(
      `battle wallet ${session.silver} disagrees with the shared wallet ${profile.snapshot().silver}`,
    );
  }
  return gained;
}

/** Mirror each committed battle-owned wallet debit (`silverSpent`) into the retained profile,
 * exactly once, at its presentation point. Offline the profile is the wallet; Official has already
 * settled the same event in its reducer, so this keeps the renderer mirror equal to it. */
export function settleLocalBattleWalletEvents(
  profile: Pick<BattlePlayerProfile, "snapshot" | "spendSilver">,
  events: readonly BattleEvent[],
): void {
  for (const event of events) {
    if (event.type !== "silverSpent") continue;
    if (profile.snapshot().silver - event.amount !== event.remaining || !profile.spendSilver(event.amount)) {
      throw new Error("Local battle silver mirror diverged");
    }
  }
}
