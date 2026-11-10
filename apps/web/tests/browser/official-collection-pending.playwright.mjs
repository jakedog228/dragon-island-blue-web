// Opt-in, muted, isolated service only. Seed with officialDungeonEggFixture.mjs first.
// Seed officialDungeonEggFixture.mjs collection; delays the real claim while Back/Close race it.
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
assert(["iphone", "ipad"].includes(mode));
const stale = process.env.DIB_COLLECTION_FAULT === "stale";
const output = path.join(root, `output/official-collection-pending-${mode}${stale ? "-stale" : ""}`);
fs.mkdirSync(output, { recursive: true });
const { loginToken } = JSON.parse(fs.readFileSync(path.join(root, "output/egg-recovery-test-account.json"), "utf8"));
const browser = await chromium.launch({ channel: "chromium", headless: true,
  args: ["--mute-audio", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: mode === "iphone" ? { width: 844, height: 390 } : { width: 1024, height: 768 } });
const capture = await createFrameCapture(page, output);
const errors = [], commands = [], rejections = [];
page.on("pageerror", error => errors.push(error.stack ?? String(error)));
page.on("console", message => {
  if (message.type() === "error" && !(stale && message.text().includes("409") &&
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
  localStorage.setItem("dib.portSettings.v1", JSON.stringify({ displayMode: mode, sound: 0, music: 0 }));
}, mode);
let releaseClaim;
const claimReleased = new Promise(resolve => { releaseClaim = resolve; });
let claimWaiting = false;
let injected = false;
await page.route("**/api/game/slots/*/commands", async route => {
  if (route.request().postDataJSON().command.type === "collection.claim") {
    claimWaiting = true;
    await claimReleased;
    if (stale && !injected) {
      injected = true;
      return route.fulfill({ status:409, contentType:"application/json", body:JSON.stringify({error:{
        code:"DECISION_STALE", message:"Injected stale Collection claim", retryable:false, correlationId:"collection-regression",
      }}) });
    }
  }
  await route.continue();
});
let snapshot, result;
const read = async () => page.evaluate(() => {
  const state = JSON.parse(window.render_game_to_text());
  return { ...state, egg: state.eggHatch ?? (state.overlay?.kind === "silver" || state.overlay?.kind === "gold" ? state.overlay : undefined) };
});
const advance = async ms => { await page.evaluate(ms => window.advanceTime(ms), ms); await page.waitForTimeout(10); };
const wait = async (predicate, name) => {
  for (let i = 0; i < 600; i++) {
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
  await wait(s => s.mode === "world" && !s.locked, "world");
  const openCollection = async () => {
  const poiName = "1-1_Turtorial_Hut_3";
  const poi = snapshot.pois.find(p => p.name === poiName);
  assert(poi);
  // Click the materialized POI flag, using its actual transformed bounds.
  const flag = await page.evaluate(({x,y}) => {
    const stack = [window.__PIXI_APP__.stage];
    while (stack.length) {
      const n = stack.pop();
      if (n.children?.length >= 2 && Math.abs(n.position.x-x)<0.01 && Math.abs(n.position.y-y)<0.01) {
        const b = n.children[1].getBounds();
        if (n.children[1].visible && b.width>0 && b.height>0) return {x:b.x+b.width/2,y:b.y+b.height/2};
      }
      if(n.children) stack.push(...n.children);
    }
  },poi.mapPosition);
  assert(flag);
  const box = await page.locator("canvas").first().boundingBox();
  const screen = await page.evaluate(() => ({w:window.__PIXI_APP__.renderer.screen.width,h:window.__PIXI_APP__.renderer.screen.height}));
  await page.mouse.click(box.x+flag.x*box.width/screen.w,box.y+flag.y*box.height/screen.h);
  await wait(s=>s.overlay?.kind==="collection", "Collection open");
  await advance(600);
  await tap("guildQuestChat");
  await wait(s=>s.overlay?.ownedPresentation?.kind==="none", "intro closed");
  };
  await openCollection();
  const beforeRewards = (await read()).player.party.filter(m => m.shortType === "CatRider1").length;
  await page.evaluate(() => { window.__oldCollectionApp = window.__PIXI_APP__; });
  await tap("collection:Collector");
  for(let i=0;i<100 && !claimWaiting;i++) await advance(50);
  assert(claimWaiting);
  await page.keyboard.press("Escape");
  await tap("collection:close");
  assert.equal((await read()).overlay?.kind,"collection","pending claim keeps its presenter");
  assert.equal(commands.filter(c=>c==="collection.claim").length,1);
  await shot("pending-claim-kept-open.png");
  releaseClaim();
  if (stale) {
    await page.waitForFunction(() => window.__PIXI_APP__ !== window.__oldCollectionApp);
    await wait(s=>s.mode==="world" && !s.locked,"reconnected world");
    await openCollection();
    await tap("collection:Collector");
  }
  await wait(s=>s.overlay?.ownedPresentation?.kind==="committed-loot","committed reward");
  await tap("popupButton:Take All");
  await wait(s=>s.overlay?.ownedPresentation?.kind==="none" && s.overlay.rows.some(r=>r.goalKey==="Collector"&&r.claimed),"claimed row");
  assert.equal(commands.filter(c=>c==="collection.claim").length,stale ? 2 : 1);
  assert.equal((await read()).player.party.filter(m=>m.shortType==="CatRider1").length,beforeRewards+1);
  await shot("claimed-once.png");
  await tap("collection:close");
  await wait(s=>s.overlay===null,"close after settlement");
  assert.deepEqual(errors,[]); assert.deepEqual(rejections,stale ? [409] : []);
  result={passed:true,mode,stale,commands,errors,rejections};
} catch(error) {
  result={passed:false,mode,error:String(error.stack??error),commands,errors};
  process.exitCode=1;
} finally {
  releaseClaim();
  await shot("final.png").catch(()=>{});
  fs.writeFileSync(path.join(output,"result.json"),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
  await browser.close();
}
