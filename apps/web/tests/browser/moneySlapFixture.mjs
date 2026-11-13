import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, zipSync, strToU8 } from "fflate";
import * as plist from "plist";

/**
 * Test-only structurally compatible fixture for official-money-slap.playwright.mjs.
 *
 * World_1-1 Field 2 gets one fixed, always-appearing Abomination whose Normal breeder adds flat
 * Speed/MaxHP (source `-[Breeder applyToTeam:]`: positive flat stats), so it acts before the
 * player's first decision of a FRESH battle and survives a few Delays. Its job's `Pass`
 * (`usable4`) gets `aiChance: 0`, leaving `MoneySlap` (usable1, SpendSilver) its only BadguyAI
 * candidate, so every enemy turn debits the player's single shared wallet by level*10 silver.
 * No reducer, client, or rule is changed: only which shipped monster/ability the encounter offers.
 */
function fixedAbomination(attack) {
  return {
    breeder: {
      arguments: { stats: { MaxHP: 400, Speed: 400, ...(attack > 0 ? { Attack: attack, Magic: attack } : {}) } },
      type: "Normal",
    },
    chanceToAppear: 1,
    exactFloor: 1,
    monsters: [{ type: "Abomination" }],
  };
}

/**
 * `poi` (default Field 2) receives the encounter. `attack` adds a flat Attack and Magic bonus
 * (MoneySlap is a CommonNuke, so Magic is what lands): with `--attack=400` the first MoneySlap one-shots a fresh starter, so the battle's opening turns
 * reach a defeat before the player's first decision (battle-opening-tutorial.playwright.mjs).
 */
function installFixedAbomination(world, { poi = "1-1_Field_2", attack = 0 } = {}) {
  const field = world.pointsOfInterest?.find((candidate) => candidate?.arguments?.instanceName === poi);
  assert(field, `fixture World_1-1 has no ${poi} POI`);
  const populator = field.arguments.encounters?.table?.["1"]?.monsterPopulator;
  assert(populator?.arguments, `fixture ${poi} has no floor-1 monster populator`);
  populator.arguments.fixedEncounters = [fixedAbomination(attack)];
  return world;
}

function onlyMoneySlap(jobs) {
  const abomination = jobs?.Misc?.Abomination;
  assert.equal(abomination?.jobAbilities?.usable1?.arguments?.instanceName, "MoneySlap");
  assert.equal(abomination.jobAbilities.usable4?.arguments?.instanceName, "Pass");
  abomination.jobAbilities.usable4.arguments.aiChance = 0;
  return jobs;
}

/** Same parser call as the browser importer (archivePackage.ts): binary bytes or XML text. */
function parseXmlPlist(bytes, name) {
  const binary = Buffer.from(bytes.subarray(0, 8)).toString("latin1") === "bplist00";
  const parsed = plist.parse(binary ? Buffer.from(bytes) : Buffer.from(bytes).toString("utf8"));
  assert(parsed !== null && typeof parsed === "object" && !Array.isArray(parsed), `${name} did not parse to a dictionary`);
  return parsed;
}

export function buildMoneySlapFixture({ sourceArchive, sourceExtracted, outputArchive, outputExtracted, poi, attack }) {
  for (const input of [sourceArchive, sourceExtracted]) assert(fs.existsSync(input), `missing fixture input: ${input}`);
  fs.rmSync(outputExtracted, { recursive: true, force: true });
  fs.cpSync(sourceExtracted, outputExtracted, { recursive: true });
  const data = path.join(outputExtracted, "data");
  const rewrite = (file, patch) => {
    const target = path.join(data, file);
    fs.writeFileSync(target, `${JSON.stringify(patch(JSON.parse(fs.readFileSync(target, "utf8"))), null, 2)}\n`);
  };
  rewrite("World_1-1.json", (world) => installFixedAbomination(world, { poi, attack }));
  rewrite("Jobs.json", onlyMoneySlap);
  // A derived convenience copy; keep it consistent so nothing reads stale Pass weights.
  if (fs.existsSync(path.join(data, "Jobs.resolved.json"))) {
    rewrite("Jobs.resolved.json", (resolved) => {
      const pass = resolved["Misc.Abomination"]?.jobAbilities?.usable4?.arguments;
      assert.equal(pass?.instanceName, "Pass");
      pass.aiChance = 0;
      return resolved;
    });
  }

  const files = unzipSync(new Uint8Array(fs.readFileSync(sourceArchive)));
  const entry = (name) => {
    const key = Object.keys(files).find((candidate) => new RegExp(`Payload/[^/]+\\.app/${name}$`, "i").test(candidate));
    assert(key, `fixture source archive has no app-root ${name}`);
    return key;
  };
  const worldPath = entry("World_1-1.plist");
  files[worldPath] = strToU8(plist.build(installFixedAbomination(parseXmlPlist(files[worldPath], worldPath), { poi, attack })));
  const jobsPath = entry("Jobs.plist");
  files[jobsPath] = strToU8(plist.build(onlyMoneySlap(parseXmlPlist(files[jobsPath], jobsPath))));
  fs.mkdirSync(path.dirname(outputArchive), { recursive: true });
  fs.writeFileSync(outputArchive, zipSync(files, { level: 6, mtime: new Date("2000-01-01T00:00:00.000Z") }));
  return Object.freeze({ outputArchive, outputExtracted, worldPath, jobsPath });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const positional = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const [sourceArchive, sourceExtracted, outputArchive, outputExtracted] = positional;
  assert(sourceArchive && sourceExtracted && outputArchive && outputExtracted,
    "usage: node moneySlapFixture.mjs <source.ipa> <source-extracted> <output.ipa> <output-extracted> [--poi=<POI>] [--attack=<n>]");
  const attack = Number(option("attack") ?? 0);
  assert(Number.isSafeInteger(attack) && attack >= 0, "--attack must be a non-negative integer");
  process.stdout.write(`${JSON.stringify(buildMoneySlapFixture({
    sourceArchive: path.resolve(sourceArchive), sourceExtracted: path.resolve(sourceExtracted),
    outputArchive: path.resolve(outputArchive), outputExtracted: path.resolve(outputExtracted),
    poi: option("poi") ?? "1-1_Field_2", attack,
  }), null, 2)}\n`);
}
