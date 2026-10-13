// Isolated renderer regression; not an earned campaign or authority acceptance run.
// Run with the repository's tsx loader (fixture construction uses the real engine).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { loadGameData } from "@dib/gamedata";
import { BattleCore, mulberry32 } from "@dib/engine";
import { loadLocalContent } from "./localContent.mjs";
import { stageGeometry } from "./stageGeometry.mjs";

const displayMode = process.env.DIB_DISPLAY_MODE ?? "iphone";
const output = path.resolve(process.env.DIB_HP_PRECISION_OUTPUT ?? `output/hp-bar-precision-${displayMode}`);
fs.mkdirSync(output, { recursive: true });
const cases = [
  { hp: 1887, max: 2388, label: "1887/2388" },
  { hp: 241, max: 1457, label: "241/1457" },
  // floorf must remain: native float multiplication lands just below thirteen.
  { hp: 13, max: 22, label: "12/22" },
];
const data = loadGameData();
const base = new BattleCore(data, [[{ shortType: "FireCub", level: 50 }],
  [{ shortType: "SnowCub", level: 1 }]], mulberry32(7), { fightingGroupSize: 1 });
const baseMax = base.maxHpOf("t0m0:FireCub");
const encounter = { backgroundKey: "FieldCombat", playerTeam: cases.map(({ hp, max }) => ({
  shortType: "FireCub", level: 50, currentHp: hp,
  flatStatBonuses: { MaxHP: max - baseMax, Speed: 10000 },
})), enemyTeam: [{ shortType: "SnowCub", level: 1 }] };
const browser = await chromium.launch({ headless: true,
  args: ["--mute-audio", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
const errors = [];
page.on("pageerror", error => errors.push(String(error)));
page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
let snapshot, labels, result;
try {
  // This Offline renderer fixture has no authority service. Model its documented unavailable
  // readiness response, rather than letting the unrelated dev proxy emit ECONNREFUSED/500.
  await page.route("**/api/game/readiness", route => route.fulfill({ status: 200,
    contentType: "application/json", body: JSON.stringify({ ready: false, installedLogicPackIds: [] }) }));
  await page.addInitScript(({ displayMode, encounter }) => {
    window.advanceTime = () => Promise.resolve();
    localStorage.setItem("dib.portSettings.v1", JSON.stringify({ displayMode, sound: 0, music: 0 }));
    window.__DIB_TEST_BATTLE_SEED__ = 7;
    window.__DIB_TEST_ENCOUNTER__ = encounter;
  }, { displayMode, encounter });
  await page.goto(process.env.DIB_WEB_URL ?? "http://127.0.0.1:15347");
  await loadLocalContent(page);
  const state = () => page.evaluate(() => JSON.parse(window.render_game_to_text()));
  const advance = async ms => {
    await page.evaluate(ms => window.advanceTime(ms), ms);
    await page.waitForTimeout(5);
  };
  await advance(3500);
  const box = await page.locator("canvas").first().boundingBox();
  assert(box);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 600; i++) {
    snapshot = await state();
    if (snapshot.presentation?.state === "awaitingPlayerChoice" && snapshot.panelVisible) break;
    await advance(25);
  }
  assert.equal(snapshot.presentation?.state, "awaitingPlayerChoice");
  await advance(1000); // settle the friendly card entrance and its HP-bar ticks
  snapshot = await state();
  for (const [index, sample] of cases.entries()) {
    const monster = snapshot.monsters.find(m => m.id === `t0m${index}:FireCub`);
    assert.equal(monster?.hp, sample.hp);
    assert.equal(monster?.maxHp, sample.max);
  }
  const geometry = await stageGeometry(page, box);
  const readLabels = () => page.evaluate(() => {
    const found = [];
    const visit = (node, visible) => {
      visible &&= node.visible !== false && node.alpha > 0;
      if (visible && node.labelNode && typeof node.setRatio === "function") {
        found.push({ text: node.labelNode.text, ratio: node.displayedRatio });
      }
      for (const child of node.children ?? []) visit(child, visible);
    };
    visit(globalThis.__PIXI_APP__.stage, true);
    return found;
  });
  // In player-choice state only the acting card is visible. Physically skip each turn to
  // inspect all three cards; do not assert visibility for the deliberately hidden team row.
  const reviewed = [];
  for (let turn = 0; turn < cases.length; turn++) {
    snapshot = await state();
    const index = Number(/^t0m(\d+):FireCub$/.exec(snapshot.activeActorId)?.[1]);
    assert(Number.isInteger(index) && cases[index], "fixture player must act before the enemy");
    assert(!reviewed.some(entry => entry.index === index), "each fixture card must receive a turn");
    labels = await readLabels();
    assert(labels.some(label => label.text === cases[index].label),
      `Missing visible native HP label ${cases[index].label}: ${JSON.stringify(labels)}`);
    reviewed.push({ index, actorId: snapshot.activeActorId, labels });
    await page.screenshot({ path: path.join(output, `card-${index}.png`), timeout: 120000 });
    if (reviewed.length === cases.length) break;
    const priorActor = snapshot.activeActorId;
    const delay = geometry.toCss(snapshot.secondaryActions.find(action => action.kind === "delay").center);
    await page.mouse.click(delay.x, delay.y);
    if ((await state()).activePopup === "confirmSkip") {
      await advance(550);
      const point = await page.evaluate(() => {
        let found;
        const visit = (node, visible) => {
          visible &&= node.visible !== false;
          if (visible && node.text === "Yes") {
            const b = node.getBounds(); found = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
          }
          for (const child of node.children ?? []) visit(child, visible);
        };
        visit(globalThis.__PIXI_APP__.stage, true);
        return found;
      });
      assert(point, "skip confirmation Yes button");
      const screen = await page.evaluate(() => ({ w: __PIXI_APP__.screen.width, h: __PIXI_APP__.screen.height }));
      const scale = Math.min(box.width / screen.w, box.height / screen.h);
      await page.mouse.click(box.x + (box.width - screen.w * scale) / 2 + point.x * scale,
        box.y + (box.height - screen.h * scale) / 2 + point.y * scale);
    }
    for (let i = 0; i < 1000; i++) {
      await advance(25); snapshot = await state();
      if (snapshot.activeActorId !== priorActor && snapshot.panelVisible &&
        snapshot.presentation?.state === "awaitingPlayerChoice") break;
    }
    assert.notEqual(snapshot.activeActorId, priorActor, "skip resumes the next player's input");
    await advance(1000);
  }
  assert.deepEqual(errors, []);
  result = { passed: true, displayMode, cases, reviewed, errors };
} catch (error) {
  result = { passed: false, displayMode, error: error.stack ?? String(error), labels, errors };
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(output, "state.json"), JSON.stringify(snapshot ?? null, null, 2));
  fs.writeFileSync(path.join(output, "result.json"), JSON.stringify(result, null, 2));
  await page.screenshot({ path: path.join(output, "final.png"), timeout: 120000 });
  await browser.close();
  console.log(JSON.stringify(result));
}
