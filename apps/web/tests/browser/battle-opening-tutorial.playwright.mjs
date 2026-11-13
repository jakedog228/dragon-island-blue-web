// Opt-in, muted: a save's first battle presents its source `checkTutorials` event (Tutorial0)
// before any turn, even when the opening turns then wipe the party, and a "NOT YOUR TURN" tap
// during those turns is recorded. Offline and Official must play the same sequence.
//


// tutorial (claimed, then shown) -> opening turns (a tap while they play claims NotYourTurnN) ->
// defeat popup. Official commits the battle, its opening and the defeat in one command, so
// official-game-v29 claims Tutorial0 inside that command and admits the NotYourTurn claim while the
// defeat is pending; through v28 both claims were refused with "Finish your saved choice".
//
// Fixture (both modes): moneySlapFixture.mjs with `--poi=1-1_Field_1 --attack=400`: Field 1's
// first encounter is a fast Abomination whose first MoneySlap one-shots a fresh starter.
// Offline (default): world demo standing on Field 1; the scenario taps its fixed encounter.
// Official (`DIB_OPENING_OFFICIAL=1`): a fresh authority with DIB_GAME_EXTRACTED_DATA=<fixture
//   extracted>/data and `DIB_TEST_AUTH_FILE` holding an invited token whose slot-1 is empty.
//   Semantic setup leaves town and stands on the tutorial hut; the browser walks into Field 1.
// `DIB_PARITY_REFERENCE=<offline trace.json>` makes the Official run assert the same trace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {loadLocalContent} from './localContent.mjs';
import {clickNativeLabel} from './nativeLabelInput.mjs';
import {createFrameCapture} from './captureFrame.mjs';

const official=process.env.DIB_OPENING_OFFICIAL==='1';
const token=official?fs.readFileSync(process.env.DIB_TEST_AUTH_FILE,'utf8').trim():undefined;
const webUrl=process.env.DIB_WEB_URL??'http://localhost:5173';
const gameUrl=process.env.DIB_GAME_URL??'http://127.0.0.1:8788';
const archive=path.resolve(process.env.DIB_CONTENT_ARCHIVE??'output/battle-opening-fixture/fixture.ipa');
const output=path.resolve(process.env.DIB_OUTPUT_DIR??`output/battle-opening-tutorial/${official?'official':'offline'}`);
fs.mkdirSync(output,{recursive:true});
const redact=value=>token?String(value).replaceAll(token,'[redacted]'):String(value);

// ---- Official semantic setup: a fresh slot standing on the tutorial hut, no battle fought ----
if(official){
 const readiness=await fetch(`${gameUrl}/api/game/readiness`).then(r=>r.json());
 assert.equal(readiness.ready,true,`game server is not ready: ${JSON.stringify(readiness)}`);
 const session=await fetch(`${gameUrl}/api/game/session`,{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({protocolVersion:'game-protocol-v1',loginToken:token,logicPackId:readiness.installedLogicPackIds[0],
   supportedEventVersions:['presentation-events-v1']})});
 if(session.status!==200)throw new Error(redact(await session.text()));
 const apiSession=await session.json();
 assert.equal(apiSession.pack.simulationVersion,'official-game-v29');
 assert(!apiSession.slots.some(s=>s.slotId==='slot-1'),'slot-1 must be empty: use a fresh disposable account');
 const headers={Authorization:`Bearer ${apiSession.token}`,'Content-Type':'application/json'};
 let serial=0,projection;
 for(const command of [{type:'slot.create',starterElement:'Water'},{type:'player.claimDialog',dialogId:'LeslieIntro1'},
  {type:'player.claimTutorialFlag',flag:'flashTownExit'},{type:'world.leaveTown'},
  {type:'world.navigate',targetPoiId:'1-1_Turtorial_Hut_1'}]){
  const response=await fetch(`${gameUrl}/api/game/slots/slot-1/commands`,{method:'POST',headers,body:JSON.stringify({
   protocolVersion:'game-protocol-v1',commandId:`browser_opening_${String(++serial).padStart(4,'0')}`,
   expectedRevision:projection?.revision??0,
   ...(projection?.decision?.decisionId===undefined?{}:{expectedDecisionId:projection.decision.decisionId}),command})});
  if(response.status!==200)throw new Error(`${command.type} failed: ${await response.text()}`);
  projection=(await response.json()).projection;
 }
 assert.equal(projection.location.kind,'world');
 assert(!projection.player.tutorialFlags.includes('Tutorial0'),'setup must not have fought a battle');
}

const browser=await chromium.launch({headless:true,args:['--mute-audio','--use-gl=angle','--use-angle=swiftshader']});
const context=await browser.newContext({viewport:{width:960,height:640}});
const page=await context.newPage(),errors=[],capture=await createFrameCapture(page,output);
page.on('pageerror',e=>errors.push(String(e)));
page.on('console',m=>{if(m.type()==='error'&&!m.text().includes('favicon'))errors.push(m.text());});
const state=()=>page.evaluate(()=>JSON.parse(window.render_game_to_text()));
const advance=async(ms=100)=>{await page.evaluate(ms=>window.advanceTime(ms),ms);await page.waitForTimeout(5);};
const commands=[];let projection;const receipts=new Set();
page.on('response',response=>{
 const pathname=new URL(response.url()).pathname;
 if(!/\/api\/game\/slots\/slot-1\/(commands|bootstrap)$/.test(pathname))return;
 const work=(async()=>{const body=await response.json();
  if(pathname.endsWith('/commands'))commands.push({status:response.status(),code:body.error?.code??null,
   command:response.request().postDataJSON()?.command??null,events:body.events??[],decision:body.projection?.decision?.type??null});
  if(response.ok())projection=body.projection??body;})();
 receipts.add(work);work.finally(()=>receipts.delete(work)).catch(e=>errors.push(String(e)));
});
const trace=[];
const mark=(entry)=>{trace.push(entry);console.log(JSON.stringify(entry));};

async function until(predicate,label,{limit=1500,dismissTutorials=true}={}){
 for(let tick=0;tick<limit;tick++){
  const s=await state();
  assert.deepEqual(errors,[],`console/page errors while waiting for ${label}`);
  assert.equal(await page.locator('.official-recovery').isVisible(),false,`a recovery prompt appeared while waiting for ${label}`);
  if(await predicate(s))return s;
  if(dismissTutorials&&s.tutorial?.okReady)await page.keyboard.press('Enter');
  else if(s.statusText?.visible)await page.keyboard.press('Enter');
  else if(s.mode==='start'){
   if(s.startup?.phase==='title')await clickNativeLabel(page,'sourceTitleTouchLayer').catch(()=>{});
   else if(s.startup?.phase==='save-select')await clickNativeLabel(page,'sourcePopupButton:slot-1').catch(()=>{});
  }
  await advance(tick%10===0?150:50);
 }
 throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(await state()).slice(0,1200)}`);
}

/** Tap a world POI's materialized state flag (save-me.playwright.mjs). */
async function tapPoi(name){
 const s=await state(),poi=s.pois.find(p=>p.name===name);
 assert(poi,`world has no ${name}`);
 const point=await page.evaluate(({x,y})=>{
  const app=window.__PIXI_APP__,stack=[app.stage];
  while(stack.length){const node=stack.pop();
   if(node?.children?.length>=2&&Math.abs(node.position?.x-x)<0.01&&Math.abs(node.position?.y-y)<0.01){
    const sprite=node.children[1],b=sprite?.getBounds?.();
    if(sprite?.visible&&b?.width>0&&b?.height>0){const box=app.canvas.getBoundingClientRect();
     return {x:box.x+(b.x+b.width/2)*box.width/app.screen.width,y:box.y+(b.y+b.height/2)*box.height/app.screen.height};}}
   if(node?.children)stack.push(...node.children);}
  return null;
 },poi.mapPosition);
 assert(point,`${name} has no state flag to tap`);
 await page.mouse.move(point.x,point.y);await page.mouse.down();await advance(16);await page.mouse.up();await advance(16);
}

/** An empty patch of battlefield: a tap here only reaches the NOT YOUR TURN probe. */
async function tapField(){
 const box=await page.locator('canvas').first().boundingBox();
 await page.mouse.click(box.x+box.width*0.33,box.y+box.height*0.42);
}

const friendlies=s=>(s.monsters??[]).filter(m=>m.id.startsWith('t0'));
const flags=s=>s.player?.tutorialFlags??[];

try{
 await page.addInitScript(({official})=>{
  window.advanceTime=()=>Promise.resolve();
  localStorage.setItem('dib.portSettings.v1',JSON.stringify({displayMode:'iphone',textResolutionMode:'modern',sound:0,music:0}));
  window.__DIB_TEST_WORLD_DEMO__=true;
  if(official)return;
  window.__DIB_TEST_SKIP_SOURCE_NEW_GAME_INTRO__=true;window.__DIB_TEST_WORLD_SEED__=17;window.__DIB_TEST_BATTLE_SEED__=5;
  window.__DIB_TEST_WORLD_NAME__='World_1-1';window.__DIB_TEST_POI_NAME__='1-1_Field_1';
  window.__DIB_TEST_FINISHED_QUEST_COUNT__=0;window.__DIB_TEST_GUILD_QUEST_NAMES__=['LiberateTownsQuest'];
  window.__DIB_TEST_WORLD_PARTY__={size:1,battingOrderSize:1,levelRange:[1,1],members:[{shortType:'FireCub',level:1}]};
  // A first battle: no battle tutorial claimed yet, as on the fresh Official slot.
  window.__DIB_TEST_PLAYER_PROFILE__={heroLevel:1,heroTotalHighestLevels:1,monsterPartyLevels:[1],silver:1000,gold:100,captureCards:{1:2,2:0,3:0},
   highestCapturedLevels:{FireCub:1},tutorialFlags:['flashTownExit']};
 },{official});
 await page.goto(webUrl);
 if(official){
  await page.locator('input[name="asset-archive"]').setInputFiles(archive);
  await page.getByLabel('Online (Beta)',{exact:true}).check();
  await page.getByLabel('Login token').fill(token);
  await page.getByRole('button',{name:'Log in',exact:true}).click();
  await page.locator('.content-gate__login-status--success').waitFor({timeout:60000});
  await page.locator('.content-gate__rights input').check();
  await page.getByRole('button',{name:'Play Online',exact:true}).click();
  await page.waitForFunction(()=>typeof window.render_game_to_text==='function');
 }else{
  await loadLocalContent(page,archive);
  await until(s=>s.startup?.phase==='title'||s.mode==='world','title');
  if((await state()).startup?.phase==='title')await page.keyboard.press('Enter');
 }
 let s=await until(x=>x.mode==='world'&&!x.locked&&!x.walking&&x.tutorial===undefined,'world');
 assert(!flags(s).includes('Tutorial0'),'this must be the save\'s first battle');
 // Offline stands on Field 1 (its fixed encounter starts on the flag tap); Official walks in.
 await tapPoi('1-1_Field_1');

 // 1. Tutorial0 comes first: no turn has been presented, so the party is untouched.
 s=await until(x=>x.mode==='battle'&&x.tutorial!=null,'Tutorial0 over the new battle',{dismissTutorials:false,limit:3000});
 assert.equal(s.tutorial.key,'Tutorial0');
 const untouched=friendlies(s).every(m=>m.hp===m.maxHp);
 assert(untouched,`a turn was presented before the tutorial: ${JSON.stringify(friendlies(s))}`);
 assert.notEqual(s.presentation?.state,'battleEnded');
 await advance(300);await capture('01-tutorial0.png');
 let pages=0;
 for(let i=0;i<200&&(await state()).tutorial!=null;i++){
  const now=await state();
  if(now.tutorial?.okReady){await page.keyboard.press('Enter');pages++;}
  await advance(50);
 }
 mark({step:'tutorial',key:'Tutorial0',pages,partyUntouched:untouched});

 // 2. The opening turns play; a tap while they do shows NOT YOUR TURN and claims its flag.
 let notYourTurnFlag=null;
 for(let i=0;i<600;i++){
  s=await state();
  assert.deepEqual(errors,[]);
  assert.equal(await page.locator('.official-recovery').isVisible(),false,'a recovery prompt appeared during the opening');
  if(s.presentation?.state==='battleEnded'&&s.postBattleButtons?.length)break;
  assert.notEqual(s.presentation?.state,'awaitingPlayerChoice','the fixture opening must wipe the party before any decision');
  if(notYourTurnFlag===null){
   await tapField();
   notYourTurnFlag=flags(await state()).find(f=>/^NotYourTurn\d$/.test(f))??null;
   if(notYourTurnFlag!==null){await advance(100);await capture('02-not-your-turn.png');}
  }
  await advance(100);
 }
 assert.equal(notYourTurnFlag,'NotYourTurn1','a tap during the opening turns must claim the first NOT YOUR TURN slot');
 mark({step:'notYourTurn',flag:notYourTurnFlag});

 // 3. Then the defeat popup the opening reached.
 s=await until(x=>x.presentation?.state==='battleEnded'&&x.activePopup==='returnToTown'&&x.postBattleButtons?.length>0,'defeat popup');
 assert(friendlies(s).every(m=>m.hp===0),'the opening must have wiped the party');
 await advance(250);await capture('03-defeat.png');
 const buttons=s.postBattleButtons.map(b=>b.label);
 mark({step:'defeat',buttons});
 await clickNativeLabel(page,`popupButton:${buttons[0]}`);
 s=await until(x=>['town','world'].includes(x.mode)&&!x.locked,'return after the defeat',{limit:3000});
 await advance(500);await capture('04-returned.png');
 mark({step:'returned',mode:s.mode,flags:['Tutorial0','NotYourTurn1'].filter(f=>flags(s).includes(f))});

 if(official){
  await Promise.all([...receipts]);
  assert.equal(projection.simulationVersion,'official-game-v29');
  assert.deepEqual(commands.filter(c=>c.status>=400),[],'no command may be refused');
  const navigate=commands.find(c=>c.command?.type==='world.navigate');
  assert(navigate,'the battle must start through world.navigate');
  const types=navigate.events.map(e=>e.type),started=types.indexOf('battle.started');
  assert(started>=0,'world.navigate must construct the battle');
  assert.deepEqual(navigate.events[started+1],{...navigate.events[started+1],type:'player.tutorialFlagClaimed',flag:'Tutorial0'},
   'the battle-constructing command must claim Tutorial0 right after battle.started');
  assert.equal(navigate.decision,'battle.defeatRecovery','the opening must already have committed the defeat');
  assert(!commands.some(c=>c.command?.type==='player.claimTutorialFlag'&&c.command.flag==='Tutorial0'),
   'the client must not claim the committed battle tutorial again');
  const notYourTurn=commands.find(c=>c.command?.type==='player.claimTutorialFlag'&&c.command.flag==='NotYourTurn1');
  assert(notYourTurn&&notYourTurn.status===200,'the NOT YOUR TURN claim must commit');
  assert.equal(notYourTurn.decision,'battle.defeatRecovery','it is admitted while the defeat is still pending');
  assert(projection.player.tutorialFlags.includes('Tutorial0')&&projection.player.tutorialFlags.includes('NotYourTurn1'));
 }
 const result={passed:true,mode:official?'official':'offline',trace,commands:commands.map(c=>({status:c.status,type:c.command?.type,
  flag:c.command?.flag,decision:c.decision})),errors};
 fs.writeFileSync(path.join(output,'trace.json'),JSON.stringify(result,null,2));
 if(process.env.DIB_PARITY_REFERENCE){
  const reference=JSON.parse(fs.readFileSync(process.env.DIB_PARITY_REFERENCE,'utf8'));
  assert.deepEqual(trace,reference.trace,'Official opening diverged from the offline reference');
  console.log('battle-opening-tutorial: Official trace matches the offline reference');
 }
 console.log(`battle-opening-tutorial ${official?'Official':'Offline'}: PASS`);
}catch(error){
 fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({error:redact(error),trace,commands,errors,latest:await state().catch(()=>null)},null,2));
 await capture('failure.png').catch(()=>{});
 throw new Error(redact(error));
}finally{await context.close();await browser.close();}
