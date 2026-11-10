// Local operator regression fixture. Reads a private copy; never edits the source save or a
// remote service. Run via tsx so the workspace's TypeScript engine/reducer exports are available.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, createHmac } from "node:crypto";
import { loadGameData, loadQuestCatalog, loadWorldData, loadCollectionCatalog } from "@dib/gamedata";
import * as official from "../../../../packages/official-game/src/index.ts";

const root = path.resolve(import.meta.dirname, "../../../..");
const localRoot = path.join(root, "output/egg-recovery-service");
const snapshotPath = process.env.DIB_EGG_RECOVERY_SAVE;
assert(snapshotPath, "DIB_EGG_RECOVERY_SAVE must name a private, operator-supplied slot copy");
const mode = process.argv[2] ?? "recovery";
assert(["recovery", "catch", "collection"].includes(mode));
const url = process.env.DIB_GAME_URL ?? "http://127.0.0.1:15327";
assert(["127.0.0.1", "localhost"].includes(new URL(url).hostname), "Local fixture service only");
const sourceRecord = JSON.parse(fs.readFileSync(snapshotPath, "utf8").replace(/^\uFEFF/, ""));
assert.equal(sourceRecord.simulationVersion, "official-game-v27");
assert.equal(sourceRecord.state.pendingEgg.origin, "dungeonCatch");
const dataDir = process.env.DIB_DATA ?? path.join(root, "extracted/data");
const data = loadGameData(dataDir);
const source = official.officialEncounterResources({
  has: name => !name.endsWith(".plist") || /-hd\.plist$/.test(name) || fs.existsSync(path.join(dataDir, name.replace(/\.plist$/, ".json"))),
  plist: name => JSON.parse(fs.readFileSync(path.join(dataDir, name.replace(/\.plist$/, ".json")), "utf8")),
});
const shortTypes = new Set(data.allMonsters().map(m => m.shortType));
const worlds = Object.keys(source.plist("Worlds.plist")).sort().map(name => loadWorldData(source, name, shortTypes));
const world = worlds.find(w => w.name === "World_1-1");
const quests = loadQuestCatalog(source);
const support = official.validateOfficialGameSupport({ data, world, worlds, resources: source, quests, startTownId: "First_City" });
const v12Support = official.createOfficialGameV12Support({ support,
  collectionCatalog: official.validateOfficialCollectionCatalog(loadCollectionCatalog(source, data), data, support) });
const packs = Object.fromEntries([12,15,16,17,18,19,20,21,22,23,24,25,26,27].map(v =>
  [v, official[`createOfficialGameV${v}LogicPackDescriptor`](sourceRecord.logicPackId, v12Support)]));
let reducer = new official.OfficialGameV12Reducer(new official.OfficialGameReducer({
  data, world, worlds, resources: source, quests, startTownId: "First_City", support, random: () => 0.5,
}), v12Support);
let prior = 12;
for (const version of [15,16,17,18,19,20,21,22,23,24,25,26,27]) {
  reducer = version === 26 ? new official.OfficialGameV26Reducer(data, reducer, packs[prior])
    : new official[`OfficialGameV${version}Reducer`](reducer, packs[prior]);
  prior = version;
}
const api = async (route, init) => {
  const response = await fetch(`${url}/api/game/${route}`, init);
  assert(response.ok, `${route}: ${response.status} ${await response.clone().text()}`);
  return response.json();
};
const credentialsPath = path.join(root, "output/egg-recovery-test-account.json");
if (!fs.existsSync(credentialsPath)) {
  const account = await api("accounts", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ protocolVersion: "game-protocol-v1", username: `Egg${Date.now().toString(36)}`, publicScoreboard: false }) });
  fs.writeFileSync(credentialsPath, JSON.stringify(account), { flag: "wx" });
}
const { loginToken } = JSON.parse(fs.readFileSync(credentialsPath, "utf8"));
const playerId = createHmac("sha256", "isolated-egg-recovery-test-secret-2026").update(`player\0${loginToken}`).digest("hex");
const segment = (label, value) => `${label}-${value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0,48)}-${createHash("sha256").update(value).digest("hex").slice(0,16)}`;
const record = structuredClone(sourceRecord);
record.playerId = playerId;
record.receipts = [];
const state = record.state;
if (mode === "catch") {
  // Deliberately rewind only this reward in the isolated fixture to exercise the live overlap.
  delete state.pendingEgg;
  const instance = "FloodedLightHouse";
  state.profile.catchQuestsDone = state.profile.catchQuestsDone.filter(name => name !== instance);
  const run = state.dungeon.run;
  run.completedCatchQuestInstances = run.completedCatchQuestInstances.filter(name => name !== instance);
  run.catchRewardCollected = false;
  run.current.session.catchRewardCollected = false;
  for (const floor of run.cachedFloors) floor.session.catchRewardCollected = false;
}
if (mode === "collection") {
  // Local-only complete Collector goal, for a delayed claim/back/close race.
  delete state.pendingEgg;
  delete state.dungeon;
  state.location = { kind: "world", worldId: "World_1-1", poiId: "1-1_Turtorial_Hut_3" };
  state.world = { ...state.world, worldId: "World_1-1", currentPoiId: "1-1_Turtorial_Hut_3",
    lastTownId: "First_City", occurrenceByPoi: {}, completedPoiIds: [], poiWins: {},
    everCompletedPoiIds: [] };
  for (const type of ["ShadowTiger", "Teddy", "Spikey"]) state.profile.highestCapturedLevels[type] = 5;
  state.collectionClaims.claimedGoalIds = [];
}
record.state = official.parseOfficialGameStateV27(data, quests, state, { dungeonResources: source });
record.projection = { ...reducer.projectPersistedState(record.state),
  slotId: record.slotId, revision: record.revision, updatedAt: record.updatedAt,
  logicPackId: record.logicPackId, simulationVersion: record.simulationVersion, trustTier: "official" };
const target = path.join(localRoot, "authoritative-slots", segment("pack",record.logicPackId),
  segment("simulation",record.simulationVersion), segment("world","World_1-1"), "players", playerId, "slot-1.json");
assert(target.startsWith(localRoot + path.sep));
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, JSON.stringify(record));
await api("session", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ protocolVersion: "game-protocol-v1", loginToken,
    logicPackId: record.logicPackId, supportedEventVersions: ["presentation-events-v1"] }) });
console.log(JSON.stringify({ mode, revision: record.revision, location: record.projection.location,
  pendingEgg: record.projection.pendingEgg?.phase, validatedLocalAccount: true }));
