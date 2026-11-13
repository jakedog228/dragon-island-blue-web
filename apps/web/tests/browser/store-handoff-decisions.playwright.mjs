// Opt-in, muted: Save Me's and the Egg repeat's Cannot Afford Store handoffs must play identically
// Offline and Official (official-game-v29), including buying the Currency Silver exchange while the
// saved decision stays pending.
//
// DIB_HANDOFF_CASE=save-me | egg-repeat (required).
// Offline (default): browser-local world demo. Save Me loses a fixed Field 1 encounter with a 1-HP
//   FireCub (the save-me.playwright.mjs store-reentry fixture); the Egg is a Gold Egg opened through
//   the `__DIB_TEST_SHOW_EGG_HATCH__` seam and spun once.
// Official (`DIB_STORE_HANDOFF_OFFICIAL=1`): an isolated authority seeded by
//   DIB_CAPTURE_FIXTURE_KIND=save-me-handoff | egg-repeat-handoff
//   tools/browser/prepare-job-level-capture.mts --write
// with `DIB_TEST_AUTH_FILE` holding that slot's login token. The browser resumes the committed
// decision (defeat recovery / spin-again question) on load.
// Both start the handoff from 2,000 silver / 99 gold: Save Me costs 100 gold, a Gold Egg repeat 298.
// `DIB_PARITY_REFERENCE=<offline trace.json>` makes the Official run assert the same trace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {loadLocalContent} from './localContent.mjs';
import {clickNativeLabel,waitNativeLabel} from './nativeLabelInput.mjs';
import {tapPixiLabel} from './pixiInput.mjs';
import {createFrameCapture} from './captureFrame.mjs';

const CASE=process.env.DIB_HANDOFF_CASE;
assert(CASE==='save-me'||CASE==='egg-repeat','DIB_HANDOFF_CASE must be save-me or egg-repeat');
const official=process.env.DIB_STORE_HANDOFF_OFFICIAL==='1';
const token=official?fs.readFileSync(process.env.DIB_TEST_AUTH_FILE,'utf8').trim():undefined;
const webUrl=process.env.DIB_WEB_URL??'http://localhost:5173';
const output=path.resolve(process.env.DIB_OUTPUT_DIR??`output/store-handoff-decisions/${CASE}-${official?'official':'offline'}`);
fs.mkdirSync(output,{recursive:true});
const EXCHANGE='silver-500';
const REPEAT_YES='popupButton:Yes (298 Gold)';

const browser=await chromium.launch({headless:true,args:['--mute-audio','--use-gl=angle','--use-angle=swiftshader']});
const context=await browser.newContext({viewport:{width:960,height:640}});
const page=await context.newPage(),errors=[],capture=await createFrameCapture(page,output);
page.on('pageerror',e=>errors.push(String(e)));
// Chromium logs every non-2xx response; the one typed 422 refusal is expected and asserted below.
const expectedRefusal=/Failed to load resource: the server responded with a status of 422\b/;
page.on('console',m=>{if(m.type()==='error'&&!m.text().includes('favicon')&&!(official&&expectedRefusal.test(m.text())))errors.push(m.text());});
const state=()=>page.evaluate(()=>JSON.parse(window.render_game_to_text()));
const advance=async(ms=100)=>{await page.evaluate(ms=>window.advanceTime(ms),ms);await page.waitForTimeout(5);};
const recoveryShown=()=>page.locator('.official-recovery').isVisible();
const commands=[];let projection;const receipts=new Set();
page.on('response',response=>{
 const pathname=new URL(response.url()).pathname;
 if(!/\/api\/game\/slots\/slot-1\/(commands|bootstrap)$/.test(pathname))return;
 const work=(async()=>{
  const body=await response.json();
  if(pathname.endsWith('/commands'))commands.push({status:response.status(),code:body.error?.code??null,
   type:response.request().postDataJSON()?.command?.type??null,events:(body.events??[]).map(e=>e.type)});
  if(response.ok())projection=body.projection??body;
 })();
 receipts.add(work);work.finally(()=>receipts.delete(work)).catch(e=>errors.push(String(e)));
});

const visible=label=>page.evaluate(wanted=>{
 if(window.__PIXI_APP__===undefined)return false;
 const stack=[window.__PIXI_APP__.stage];
 const shown=node=>{for(;node;node=node.parent)if(!node.visible||!node.renderable)return false;return true;};
 while(stack.length){const node=stack.pop();if(node?.label===wanted&&shown(node))return true;if(node?.children)stack.push(...node.children);}
 return false;
},label);
const clickText=async text=>{
 const point=await page.evaluate(wanted=>{
  const app=window.__PIXI_APP__,stack=[app.stage];let found=null;
  while(stack.length){const node=stack.pop();
   if(node?.text===wanted&&node.visible&&node.renderable){const b=node.getBounds();found={x:b.x+b.width/2,y:b.y+b.height/2};}
   if(node?.children)stack.push(...node.children);}
  if(!found)return null;const box=app.canvas.getBoundingClientRect();
  return {x:box.x+found.x*box.width/app.screen.width,y:box.y+found.y*box.height/app.screen.height};
 },text);
 assert(point,`missing visible text ${text}`);await page.mouse.click(point.x,point.y);
};
/** Press a popup button once its source pop-in/ordered-input gate has settled. */
async function press(label){await waitNativeLabel(page,label);await advance(250);await clickNativeLabel(page,label);}

/** Popup flow and wallet checkpoints: the parity contract between the two modes. */
const trace=[];let base;
const wallet=s=>({silver:s.player?.silver,gold:s.player?.gold});
const delta=s=>({silver:wallet(s).silver-base.silver,gold:wallet(s).gold-base.gold});
const mark=(step,s,extra={})=>{trace.push({step,delta:delta(s),...extra});console.log(JSON.stringify({...trace.at(-1),wallet:wallet(s)}));};

async function until(predicate,label,limit=1500){
 for(let tick=0;tick<limit;tick++){
  const s=await state();
  assert.deepEqual(errors,[],`console/page errors while waiting for ${label}`);
  assert.equal(await recoveryShown(),false,`"Action could not complete" appeared while waiting for ${label}`);
  if(await predicate(s))return s;
  if(s.tutorial?.okReady)await page.keyboard.press('Enter');
  else if(s.statusText?.visible)await page.keyboard.press('Enter');
  else if(s.mode==='start'){
   if(s.startup?.phase==='title')await clickNativeLabel(page,'sourceTitleTouchLayer').catch(()=>{});
   else if(s.startup?.phase==='save-select')await clickNativeLabel(page,'sourcePopupButton:slot-1').catch(()=>{});
  }
  await advance(tick%10===0?150:50);
 }
 throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(await state()).slice(0,1200)}`);
}

async function onlineGate(){
 await page.locator('input[name="asset-archive"]').setInputFiles(process.env.DIB_CONTENT_ARCHIVE??path.resolve('Dragon_Island_Blue_1.1.0.ipa'));
 await page.getByLabel('Online (Beta)',{exact:true}).check();
 await page.getByLabel('Login token').fill(token);
 await page.getByRole('button',{name:'Log in',exact:true}).click();
 await page.locator('.content-gate__login-status--success').waitFor({timeout:60000});
 await page.locator('.content-gate__rights input').check();
 await page.getByRole('button',{name:'Play Online',exact:true}).click();
 await page.waitForFunction(()=>typeof window.render_game_to_text==='function');
}

// ---- Offline setup (mirrors save-me.playwright.mjs / egg-hatch.playwright.mjs fixtures) ----
const offlineInit=CASE==='save-me'
 ?{party:{size:1,battingOrderSize:1,levelRange:[1,1],members:[{shortType:'FireCub',level:1,currentHp:1}]},
   profile:{heroLevel:6,monsterPartyLevels:[1],silver:2000,gold:99,captureCards:{1:0,2:0,3:0},highestCapturedLevels:{FireCub:1},
    licenseType:'Apprentice',tutorialFlags:['FirstShop','FirstCharacterDisplay','Tutorial0','Tutorial1','TournamentTutorial','SaveMe']},
   poi:'1-1_Field_1',worldSeed:17}
 :{party:{size:3,battingOrderSize:3,levelRange:[20,20]},
   profile:{heroLevel:20,monsterPartyLevels:[20,20,20],silver:2000,gold:99,captureCards:{1:0,2:0,3:0},highestCapturedLevels:{},
    tutorialFlags:['FirstShop','FirstCharacterDisplay','Tutorial0','Tutorial1','Tutorial2','TournamentTutorial','flashTownExit']},
   poi:null,worldSeed:0x454747};

async function offlineSaveMeDefeat(){
 const world=await until(s=>s.mode==='world','world');
 const current=world.pois.find(p=>p.name===world.currentPoi);
 assert(current,'current world POI missing');
 // Tap the materialized state flag of the current POI: its fixed encounter (save-me.playwright.mjs).
 const flag=await page.evaluate(({x,y})=>{
  const app=window.__PIXI_APP__,stack=[app.stage];
  while(stack.length){const node=stack.pop();
   if(node?.children?.length>=2&&Math.abs(node.position?.x-x)<0.01&&Math.abs(node.position?.y-y)<0.01){
    const sprite=node.children[1],b=sprite?.getBounds?.();
    if(sprite?.visible&&b?.width>0&&b?.height>0){const box=app.canvas.getBoundingClientRect();
     return {x:box.x+(b.x+b.width/2)*box.width/app.screen.width,y:box.y+(b.y+b.height/2)*box.height/app.screen.height};}}
   if(node?.children)stack.push(...node.children);}
  return null;
 },current.mapPosition);
 assert(flag,`current POI ${current.name} has no state flag`);
 await page.mouse.move(flag.x,flag.y);await page.mouse.down();await advance(16);await page.mouse.up();await advance(16);
 await until(s=>s.mode==='battle','fixed world encounter');
 for(let i=0;i<200;i++){
  const s=await state();
  if(s.mode==='battle'&&s.presentation?.state==='battleEnded'&&s.activePopup==='returnToTown')return;
  if(s.activePopup==='encounterChat'){await advance(550);await clickNativeLabel(page,'guildQuestChat');}
  else if(s.activePopup==='confirmSkip')await clickText('Yes');
  else if(s.presentation?.state==='awaitingPlayerChoice'&&s.panelVisible&&!s.turnOrderAnimating)await tapPixiLabel(page,'secondary:delay');
  else if(s.statusText?.visible)await page.keyboard.press('Enter');
  await advance(1000);
 }
 throw new Error('Offline battle did not reach defeat');
}

async function offlineEggToRepeatQuestion(){
 let s=await until(x=>x.mode==='town','town');
 await advance(1000);s=await state();
 for(let i=0;s.overlay?.kind==='townEnterChat'&&i<20;i++){await advance(550);await clickNativeLabel(page,'guildQuestChat');s=await state();}
 await advance(12000);
 await page.waitForFunction(()=>typeof window.__DIB_TEST_SHOW_EGG_HATCH__==='function');
 await page.evaluate(()=>{void window.__DIB_TEST_SHOW_EGG_HATCH__('gold');});
 await until(x=>x.overlay?.kind==='gold'&&x.overlay?.phase==='rolling','Gold reel');
 await waitNativeLabel(page,'eggHatch:background');
 const bounds=await page.evaluate(()=>{
  const app=window.__PIXI_APP__,stack=[app.stage];
  while(stack.length){const node=stack.pop();if(node?.label==='eggHatch:background'){const b=node.getBounds(),box=app.canvas.getBoundingClientRect();
   return {gx:b.x+b.width/2,gy:b.y+b.height/2,
    x:box.x+(b.x+b.width/2)*box.width/app.screen.width,y:box.y+(b.y+b.height/2)*box.height/app.screen.height};}
   if(node?.children)stack.push(...node.children);}
  return null;});
 assert(bounds,'Gold reel background missing');
 // The reel owns input only once nothing (the opening popup) covers it (egg-hatch.playwright.mjs).
 await until(()=>page.evaluate(({gx,gy})=>{
  const path=[];for(let n=window.__PIXI_APP__.renderer.events.rootBoundary.hitTest(gx,gy);n;n=n.parent)path.push(n.label);
  return path.includes('eggHatch:gold');
 },bounds),'Gold reel to own the pointer');
 await page.mouse.move(bounds.x,bounds.y);await page.mouse.down();
 assert.equal((await state()).overlay.pressed,true,'Gold reel did not claim pointer-down');
 await advance(1525);await page.mouse.up();
 await until(x=>x.overlay?.selected!=null,'Gold reel stop');
 // Settle the prize (Keep a monster; a currency prize has no choice) up to the spin-again question.
 for(let i=0;i<400;i++){
  if(await visible(REPEAT_YES))return;
  if(await visible('popupButton:Keep'))await press('popupButton:Keep');
  await advance(100);
 }
 throw new Error('Gold Egg spin-again question did not appear');
}

/** Walk the Currency carousel to the 500-silver exchange and buy it (capture-store-handoff). */
async function buyExchange(){
 for(let step=0;step<20;step++){
  const s=await until(x=>x.defeatRecovery?.store!=null&&x.defeatRecovery.store.purchasePending===false,'Store under the handoff');
  const store=s.defeatRecovery.store;
  if(store.selectedId===EXCHANGE&&Math.abs(store.visualIndex-store.selectedIndex)<0.01)break;
  const targetIndex=store.selectedIndex+(store.selectedIndex<6?1:-1);
  assert(store.cards.some(c=>c.index===targetIndex&&c.visible),`no visible Store card toward ${EXCHANGE}: ${JSON.stringify(store)}`);
  await clickNativeLabel(page,`store:card:${targetIndex}`);
  for(let i=0;i<40;i++){await advance(50);const now=(await state()).defeatRecovery.store;
   if(Math.abs(now.visualIndex-now.selectedIndex)<0.01)break;}
 }
 assert.equal((await state()).defeatRecovery.store.selectedId,EXCHANGE);
 await clickNativeLabel(page,'store:buy');
 await waitNativeLabel(page,'popupButton:Purchase');await capture('03-confirm.png');
 await clickNativeLabel(page,'popupButton:Purchase');
 const before=base;
 return until(x=>x.defeatRecovery?.store?.purchasePending===false&&x.defeatRecovery.store.balances?.silver===wallet(x).silver&&
  wallet(x).silver===before.silver+500,'exchange settlement');
}

const atQuestion=CASE==='save-me'
 ?s=>s.activePopup==='returnToTown'&&s.postBattleButtons?.map(b=>b.label).join(',')==='Yes,No'
 :async()=>await visible(REPEAT_YES)&&await visible('popupButton:No');

try{
 await page.addInitScript(({official,init})=>{
  window.advanceTime=()=>Promise.resolve();
  localStorage.setItem('dib.portSettings.v1',JSON.stringify({displayMode:'iphone',textResolutionMode:'modern',sound:0,music:0}));
  window.__DIB_TEST_WORLD_DEMO__=true;
  if(official)return;
  window.__DIB_TEST_SKIP_SOURCE_NEW_GAME_INTRO__=true;window.__DIB_TEST_WORLD_SEED__=init.worldSeed;
  window.__DIB_TEST_BATTLE_SEED__=5;
  if(init.poi!==null){window.__DIB_TEST_WORLD_NAME__='World_1-1';window.__DIB_TEST_POI_NAME__=init.poi;
   window.__DIB_TEST_FINISHED_QUEST_COUNT__=0;window.__DIB_TEST_GUILD_QUEST_NAMES__=['LiberateTownsQuest'];}
  window.__DIB_TEST_WORLD_PARTY__=init.party;window.__DIB_TEST_PLAYER_PROFILE__=init.profile;
 },{official,init:offlineInit});
 await page.goto(webUrl);
 if(official)await onlineGate();
 else{
  await loadLocalContent(page);
  await until(s=>s.startup?.phase==='title'||['world','town','dungeon'].includes(s.mode),'title');
  if((await state()).startup?.phase==='title')await page.keyboard.press('Enter');
  if(CASE==='save-me')await offlineSaveMeDefeat();else await offlineEggToRepeatQuestion();
 }

 // 1. The saved decision is presented (Official: resumed from the committed continuation).
 let s=await until(atQuestion,'the Save Me / spin-again question');
 base=wallet(s);
 if(official)assert.deepEqual(base,{silver:2000,gold:99},'fixture wallet');
 else if(CASE==='save-me')assert.deepEqual(base,{silver:2000,gold:99},'offline fixture wallet');
 assert(base.gold<(CASE==='save-me'?100:298),'the paid choice must be unaffordable');
 await advance(250);await capture('01-question.png');mark('question',s);

 // 2. Choose the paid option: Cannot Afford / NotEnough over Store category 3. Never a restore.
 if(CASE==='save-me')await press('popupButton:Yes');else await press(REPEAT_YES);
 s=await until(x=>x.defeatRecovery?.store?.category===3&&(CASE==='save-me'
  ?x.activePopup==='returnToTown'&&x.postBattleButtons?.map(b=>b.label).join(',')==='Ok':true),'Cannot Afford over Store category 3');
 await waitNativeLabel(page,'popupButton:Ok');
 await advance(250);await capture('02-cannot-afford.png');
 mark('cannotAfford',s,{storeCategory:s.defeatRecovery.store.category,storeOpenCount:s.defeatRecovery.storeOpenCount});
 await clickNativeLabel(page,'popupButton:Ok');

 // 3. Buy the 500-silver exchange (10 gold) while the decision stays pending.
 s=await buyExchange();
 assert.deepEqual(s.defeatRecovery.store.balances,wallet(s));
 await advance(300);await capture('04-exchanged.png');mark('exchanged',s,{storeBalances:delta({player:s.defeatRecovery.store.balances})});

 // 4. Close the Store: the same question returns with the new wallet; the paid choice still
 // needs gold the exchange did not give.
 await clickNativeLabel(page,'store:close');
 s=await until(async x=>x.defeatRecovery?.store==null&&await atQuestion(x),'question after the Store closes');
 assert.equal(s.defeatRecovery.storeCloseCount,1);
 await advance(250);await capture('05-question-again.png');mark('questionAgain',s);

 // 5. Decline: Return to town / finish the Egg.
 await press('popupButton:No');
 if(CASE==='save-me')s=await until(x=>['town','world'].includes(x.mode)&&!x.locked,'return after declining Save Me',3000);
 else s=await until(async x=>!(await visible('popupButton:No'))&&x.overlay?.kind!=='gold','Egg flow close');
 await advance(250);await capture('06-declined.png');mark('declined',s,{},false);

 if(official){
  await Promise.all([...receipts]);
  assert.equal(projection.simulationVersion,'official-game-v29');
  assert.deepEqual({silver:projection.player.silver,gold:projection.player.gold},{silver:2500,gold:89});
  assert.equal(projection.decision?.type===undefined||!/defeat|egg/i.test(projection.decision.type),true,`decision left pending: ${JSON.stringify(projection.decision)}`);
  const failures=commands.filter(c=>c.status>=400);
  assert.deepEqual(failures.map(c=>[c.type,c.code]),[[CASE==='save-me'?'battle.resolveDefeat':'egg.repeat','INSUFFICIENT_FUNDS']],JSON.stringify(commands));
  assert.equal(commands.filter(c=>c.events.includes('store.purchased')).length,1,'the exchange must commit exactly once');
 }
 const result={passed:true,case:CASE,mode:official?'official':'offline',trace,commands,errors};
 fs.writeFileSync(path.join(output,'trace.json'),JSON.stringify(result,null,2));
 if(process.env.DIB_PARITY_REFERENCE){
  const reference=JSON.parse(fs.readFileSync(process.env.DIB_PARITY_REFERENCE,'utf8'));
  assert.deepEqual(trace,reference.trace,'Official handoff flow diverged from the offline reference');
  console.log('store-handoff-decisions: Official trace matches the offline reference');
 }
 console.log(`store-handoff-decisions ${CASE} ${official?'Official':'Offline'}: PASS`);
}catch(error){
 const message=token?String(error).replaceAll(token,'[redacted]'):String(error);
 fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({error:message,trace,commands,errors,latest:await state().catch(()=>null)},null,2));
 await capture('failure.png').catch(()=>{});
 throw new Error(message);
}finally{await context.close();await browser.close();}
