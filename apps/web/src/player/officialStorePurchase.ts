import type { PlayerProfile, StorePurchaseResult, StoreStock } from "@dib/player-domain";
import type { InstalledCommandResult } from "../authority/gameAuthorityClient.js";

/**
 * Read the authority's committed checkout for `stock` out of a `store.purchase` result. Every
 * value comes from the committed event; an Egg's kind comes from the continuation the authority
 * opened, never re-derived from the stock.
 */
export function committedStorePurchase(
  stock: StoreStock,
  result: InstalledCommandResult,
  pendingEggKind?: "silver" | "gold",
): StorePurchaseResult {
  const event = result.events.find((candidate) =>
    candidate.type === "store.purchased" && candidate.stockId === stock.id);
  if (event === undefined || event.type !== "store.purchased") {
    throw new Error(`official store purchase ${stock.id} omitted its committed result`);
  }
  const receivedItems = Object.freeze(event.receivedItems.map((item) => Object.freeze(
    item.kind === "gem"
      ? { ...item, enabledStats: Object.freeze([...item.enabledStats]) }
      : { ...item },
  )));
  return Object.freeze({
    stockId: event.stockId,
    quantity: event.quantity,
    currency: event.currency,
    spent: event.spent,
    balance: event.balance,
    receivedItems,
    ...(pendingEggKind === undefined ? {} : { pendingEggKind }),
  });
}

/**
 * Copy a committed Store checkout into the retained renderer profile.
 *
 * Online the authority owns the debit; nothing here decides anything. The mirror exists because
 * the Store, the HUD, a battle's wallet and an Egg's repeat question all read the local profile.
 * Every value comes from the committed event except the stock-shaped side effects the event does
 * not enumerate.
 */
export function mirrorCommittedStorePurchase(
  profile: PlayerProfile,
  stock: StoreStock,
  purchase: StorePurchaseResult,
): void {
  const paid = purchase.currency === "silver"
    ? profile.spendSilver(purchase.spent)
    : profile.spendGold(purchase.spent);
  if (!paid) {
    throw new Error(
      `retained ${purchase.currency} disagrees with the Store purchase the authority committed`,
    );
  }
  for (const item of purchase.receivedItems) {
    if (item.kind === "usable") {
      profile.inventory.addUsable(item.definitionPath, item.instanceName, item.level);
    } else if (item.kind === "gem") {
      profile.inventory.addGem({
        definitionPath: item.definitionPath,
        level: item.level,
        quality: item.quality,
        slot: item.slot,
        enabledStats: item.enabledStats,
      });
    }
  }
  // `purchaseStoreStock` applies these per unit and reports no received item for them. Egg
  // receipt entries above are transient LootPageProvider presentation and require no mirror.
  for (let index = 0; index < purchase.quantity; index += 1) {
    if (stock.kind === "recipe") profile.learnCombineRecipe(stock.combineName);
    else if (stock.kind === "spiritTotem") profile.awardSpiritTotem(stock.shortType);
    else if (stock.kind === "silverExchange") profile.awardSilver(stock.silverAmount);
  }
  if (purchase.balance !== profile.snapshot()[purchase.currency]) {
    throw new Error(`retained ${purchase.currency} balance disagrees with the committed Store purchase`);
  }
}
