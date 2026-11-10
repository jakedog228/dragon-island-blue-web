// Opt-in, muted, isolated service only. Seed with officialDungeonEggFixture.mjs first.
// Verifies pending-prize recovery and a catch reward sharing a room with unclaimed treasure.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { clickNativeLabel, waitNativeLabel } from "./nativeLabelInput.mjs";
import { createFrameCapture } from "./captureFrame.mjs";
import { stageGeometry } from "./stageGeometry.mjs";

const root = path.resolve(import.meta.dirname, "../../../..");
const webUrl = process.env.DIB_WEB_URL ?? "http://127.0.0.1:15328";
assert(["127.0.0.1", "localhost"].includes(new URL(webUrl).hostname), "Local isolated service only");
const mode = process.env.DIB_DISPLAY_MODE ?? "iphone";
const scenario = process.env.DIB_EGG_SCENARIO ?? "recovery";
const reloads = process.env.DIB_EGG_RELOADS !== "0";
const fault = process.env.DIB_EGG_RECOVERY_FAULT ?? "none";
assert(["none", "stale", "guard"].includes(fault));
assert(["recovery", "catch"].includes(scenario));
const output = path.join(root, `output/official-dungeon-egg-${scenario}-${mode}${reloads ? "" : "-live"}${fault === "none" ? "" : `-${fault}`}`);
fs.mkdirSync(output, { recursive: true });
const { loginToken } = JSON.parse(fs.readFileSync(path.join(root, "output/egg-recovery-test-account.json"), "utf8"));
const browser = await chromium.launch({ channel: "chromium", headless: true,
  args: ["--mute-audio", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: mode === "iphone" ? { width: 844, height: 390 } : { width: 1024, height: 768 } });
const capture = await createFrameCapture(page, output);
const errors = [], commands = [], rejections = [];
page.on("pageerror", error => errors.push(error.stack ?? String(error)));
page.on("console", message => {
  if (message.type() === "error" && !(fault === "stale" && message.text().includes("409") &&
      message.location().url.endsWith("/commands"))) errors.push(message.text());
});
page.on("request", request => {
  if (new URL(request.url()).pathname.endsWith("/commands")) commands.push(request.postDataJSON().command.type);
});
page.on("response", response => {
  if (new URL(response.url()).pathname.endsWith("/commands") && response.status() !== 200) rejections.push(response.status());
});
await page.addInitScript(mode => {
  window.advanceTime = () => Promise.resolve();
  window.__DIB_TEST_WORLD_DEMO__ = true;
  window.__DIB_TEST_SESSION_RESTARTS__ = true;
  localStorage.setItem("dib.portSettings.v1", JSON.stringify({ displayMode: mode, sound: 0, music: 0 }));
}, mode);
let injected = false;
if (fault === "stale") await page.route("**/api/game/slots/*/commands", async route => {
  if (!injected && route.request().postDataJSON().command.type === "egg.resolvePrize") {
    injected = true;
    await route.fulfill({ status:409, contentType:"application/json", body:JSON.stringify({error:{
      code:"DECISION_STALE", message:"Injected stale decision", retryable:false, correlationId:"continuation-regression",
    }}) });
  } else await route.continue();
});
let snapshot, result;
const read = async () => page.evaluate(() => {
  const state = JSON.parse(window.render_game_to_text());
  return { ...state, egg: state.eggHatch ?? (state.overlay?.kind === "silver" || state.overlay?.kind === "gold" ? state.overlay : undefined) };
});
const advance = async ms => { await page.evaluate(ms => window.advanceTime(ms), ms); await page.waitForTimeout(10); };
const wait = async (predicate, name) => {
  for (let i = 0; i < 1800; i++) {
    assert.deepEqual(errors, [], name);
    snapshot = await read();
    if (predicate(snapshot)) return snapshot;
    await advance(50);
  }
  throw new Error(`Timed out: ${name}`);
};
const tap = async label => {
  await waitNativeLabel(page, label);
  await advance(300);
  await clickNativeLabel(page, label);
};
const shot = async name => {
  await advance(300);
  await page.evaluate(() => window.__PIXI_APP__.render());
  await page.waitForTimeout(100);
  await capture(name);
  fs.writeFileSync(path.join(output, name.replace(/\.png$/, "-controls.json")), JSON.stringify(await page.evaluate(() => {
    const out = [], stack = [window.__PIXI_APP__.stage];
    while (stack.length) {
      const node = stack.pop();
      if (node.label?.startsWith("popupButton:")) {
        const parents = []; for (let n = node; n; n = n.parent) parents.push({label:n.label, visible:n.visible, alpha:n.alpha, z:n.zIndex, scale:[n.scale.x,n.scale.y],event:n.eventMode});
        out.push({label:node.label, bounds:node.getBounds(),parents});
      }
      if(node.children) stack.push(...node.children);
    }return out;
  }),null,2));
  fs.writeFileSync(path.join(output, name.replace(/\.png$/, ".json")), JSON.stringify(await read(), null, 2));
};
async function launch(reload = false) {
  if (reload) await page.reload(); else await page.goto(webUrl);
  await page.locator('input[name="asset-archive"]').setInputFiles(process.env.DIB_CONTENT_ARCHIVE);
  await page.getByLabel("Online (Beta)", { exact: true }).check();
  await page.getByLabel("Login token").fill(loginToken);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await page.locator(".content-gate__login-status--success").waitFor({ timeout: 120000 });
  await page.locator(".content-gate__rights input").check();
  await page.getByRole("button", { name: "Play Online", exact: true }).click();
  await page.waitForFunction(() => typeof window.render_game_to_text === "function");
  await wait(s => s.startup?.phase === "title", "title");
  await advance(500); await page.keyboard.press("Enter");
  await wait(s => s.startup?.phase === "save-select", "save selection");
  await advance(500);
  const geometry = await stageGeometry(page, await page.locator("canvas").first().boundingBox());
  const slot = snapshot.startup.menu.buttons.find(button => button.id === "slot-1");
  const point = geometry.toCss({ x: slot.x + slot.w / 2, y: slot.y + slot.h / 2 });
  await page.mouse.click(point.x, point.y);
}
try {
  await launch();
  if (scenario === "catch") {
    await tap("catchQuestClose");
    await tap("popupButton:Take All"); // catch reward's own loot, never room treasure
    await wait(s => s.egg?.phase === "rolling", "catch Egg spin");
    assert(!commands.includes("dungeon.openTreasure"));
    for (let i = 0; i < 4 && (await read()).floorDetectionChat; i++) {
      await advance(800); await page.keyboard.press("Enter"); await advance(300);
    }
    await shot("catch-rolling.png");
    // Real reload with a committed spinning continuation must resume it before room loot.
    if (reloads) {
      await launch(true);
      await wait(s => s.egg?.phase === "rolling", "spinning Egg reload");
    }
    assert(!commands.includes("dungeon.openTreasure"));
    // The restored reel reports rolling before its pop-in/scene transition has finished.
    await advance(800);
    const geometry = await stageGeometry(page, await page.locator("canvas").first().boundingBox());
    const point = geometry.toCss({ x: geometry.screenPt.w / 2, y: geometry.screenPt.h / 2 });
    await page.mouse.move(point.x, point.y); await page.mouse.down();
    assert.equal((await read()).egg.pressed, true, "physical press must reach the restored reel");
    await advance(1800); await page.mouse.up();
  }
  await wait(s => s.egg?.phase === "reward" || s.egg?.phase === "question", "landed prize");
  const prize = snapshot.egg.selected;
  assert(!commands.includes("dungeon.openTreasure"), "room treasure must wait for Egg decisions");
  if (scenario === "recovery") assert.equal(prize.shortType, "SerpentKnight");
  await waitNativeLabel(page, snapshot.egg.phase === "reward" && prize.kind === "monster" ? "popupButton:Keep" : "popupButton:No");
  // Back is not an answer to a required saved choice, even with a parent Store/Collection open.
  await page.keyboard.press("Escape"); await advance(300);
  await waitNativeLabel(page, prize.kind === "monster" ? "popupButton:Keep" : "popupButton:No");
  await shot("prize-before-treasure.png");
  if (fault === "guard") {
    await page.evaluate(() => {
      window.__oldEggApp = window.__PIXI_APP__;
      void window.__DIB_TEST_RESTART_SESSION__.officialCommand({type:"dungeon.openTreasure",treasureId:"stale-intent"})
        .catch(error => { window.__guardResult = error.name; });
    });
    await page.getByRole("heading",{name:"Finish your saved choice"}).waitFor();
    assert(!commands.includes("dungeon.openTreasure"), "preflight must refuse before transport");
    await page.getByRole("button",{name:"Continue",exact:true}).click();
    await page.waitForFunction(() => window.__PIXI_APP__ !== window.__oldEggApp);
    await wait(s => s.egg?.phase === "reward", "guarded saved-choice recovery");
  }
  if (fault === "stale") {
    await page.evaluate(() => { window.__oldEggApp = window.__PIXI_APP__; });
    await tap("popupButton:Keep");
    await page.waitForFunction(() => window.__PIXI_APP__ !== window.__oldEggApp);
    await wait(s => s.egg?.phase === "reward", "startup reconciliation preserves imported content");
    assert(injected);
  }
  if (snapshot.egg.phase === "reward" && prize.kind === "monster") await tap("popupButton:Keep");
  await wait(s => s.egg?.phase === "question", "repeat decision");
  // Repeat/finish is another persisted phase that must survive reload without duplicate awards.
  if (reloads) {
    await launch(true);
    await wait(s => s.egg?.phase === "question", "settled Egg reload");
  }
  await waitNativeLabel(page, "popupButton:No");
  await page.keyboard.press("Escape"); await advance(300);
  await waitNativeLabel(page, "popupButton:No");
  assert(!commands.includes("dungeon.openTreasure"));
  await shot("repeat-decision.png");
  await tap("popupButton:No");
  await wait(s => !s.egg, "Egg finish");
  await advance(500);
  const hasCatchDisplay = await page.evaluate(() => {
    const stack = [window.__PIXI_APP__.stage];
    while (stack.length) { const n = stack.pop(); if (n.label === "catchQuestClose") return true; if (n.children) stack.push(...n.children); }
    return false;
  });
  if (hasCatchDisplay) await tap("catchQuestClose"); // already-collected informational popup
  await advance(500);
  await shot("treasure-after-egg.png");
  await tap("popupButton:Take All");
  await wait(s => commands.includes("dungeon.openTreasure") && !s.pendingAction && !s.lootProvider && s.started, "treasure and startup complete");
  assert(commands.indexOf("egg.finish") < commands.indexOf("dungeon.openTreasure"));
  assert.equal(commands.filter(c => c === "egg.resolvePrize").length, fault === "stale" ? 2 : 1, "prize settled exactly once across reload (plus the injected refusal)");
  assert.equal(commands.filter(c => c === "egg.finish").length, 1);
  assert.equal(commands.filter(c => c === "dungeon.openTreasure").length, 1);
  assert.deepEqual(errors, []); assert.deepEqual(rejections, fault === "stale" ? [409] : []);
  await shot("recovered-dungeon.png");
  for (let i = 0; i < 4 && (await read()).floorDetectionChat; i++) {
    await advance(800); await page.keyboard.press("Enter"); await advance(300);
  }
  await wait(s => !s.floorDetectionChat, "floor notice dismissed");
  const room = snapshot.currentRoomId;
  assert(snapshot.availableDirections.includes("south"), "fixture needs an ordinary exit to verify play resumes");
  await page.keyboard.press("s");
  await wait(s => s.currentRoomId !== room && !s.locked, "ordinary movement after recovery");
  assert(commands.includes("dungeon.selectRoom"));
  assert.deepEqual(errors, []); assert.deepEqual(rejections, fault === "stale" ? [409] : []);
  await shot("movement-after-recovery.png");
  result = { passed: true, scenario, mode, reloads, fault, prize, commands, errors, rejections };
} catch (error) {
  result = { passed: false, scenario, mode, error: String(error.stack ?? error), commands, errors, rejections };
  process.exitCode = 1;
} finally {
  try { await shot("final.png"); } catch {}
  fs.writeFileSync(path.join(output, "result.json"), JSON.stringify(result, null, 2));
  await browser.close(); console.log(JSON.stringify(result));
}
