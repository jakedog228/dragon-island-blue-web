import type { PresentationEventV1 } from "@dib/game-protocol";
import { BATTLE_CHECK_TUTORIAL_IMAGES } from "../ui/plotGameFlowMath.js";

/**
 * The `checkTutorials` claims a committed result made for the battles it constructed.
 *
 * official-game-v29 claims a constructed battle's Tutorial0/Tutorial1 in the same command, as the
 * event right after that battle's `battle.started` and before any turn. The fresh BattleNode
 * presents exactly that event (`BattleNodeDeps.authority.openingTutorial`), which is the source
 * order: the tutorial, then the opening turns, then whatever decision they reach.
 */
export function committedBattleTutorials(
  events: readonly PresentationEventV1[],
): ReadonlyArray<readonly [battleId: string, flag: string]> {
  const claims: Array<readonly [string, string]> = [];
  for (let index = 0; index < events.length; index += 1) {
    const started = events[index]!;
    if (started.type !== "battle.started") continue;
    const next = events[index + 1];
    if (
      next?.type === "player.tutorialFlagClaimed" &&
      Object.prototype.hasOwnProperty.call(BATTLE_CHECK_TUTORIAL_IMAGES, next.flag)
    ) {
      claims.push([started.battleId, next.flag]);
    }
  }
  return claims;
}
