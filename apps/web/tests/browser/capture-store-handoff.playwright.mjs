// Opt-in, muted: the capture Cannot Afford Store handoff must play identically Offline and Official.
//
// Playtest (Cave of Earlsome floor 5): 242 silver / 117 gold, Light Crawler, and the 41% CardSilver
// costs 250 silver. Source flow: choose the card -> CannotAfford over Store category 3 -> buy the
// 500-silver exchange (10 gold) -> close -> choose the same card -> it buys and resolves.
//
// Offline (default): standalone `__DIB_TEST_ENCOUNTER__` fixture, browser-local wallet.
// Official (`DIB_STORE_HANDOFF_OFFICIAL=1`): an isolated authority seeded by
//   DIB_CAPTURE_FIXTURE_KIND=store-handoff tools/browser/prepare-job-level-capture.mts --write
// with `DIB_TEST_AUTH_FILE` holding that slot's login token.
// `DIB_PARITY_REFERENCE=<offline trace.json>` makes the Official run assert the same trace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {loadLocalContent} from './localContent.mjs';
import {clickNativeLabel,waitNativeLabel} from './nativeLabelInput.mjs';
import {createFrameCapture} from './captureFrame.mjs';

const official=process.env.DIB_STORE_HANDOFF_OFFICIAL==='1';
const token=official?fs.readFileSync(process.env.DIB_TEST_AUTH_FILE,'utf8').trim():undefined;
const webUrl=process.env.DIB_WEB_URL??'http://localhost:5173';
const output=path.resolve(process.env.DIB_OUTPUT_DIR??`output/capture-store-handoff/${official?'official':'offline'}`);
fs.mkdirSync(output,{recursive:true});
const TARGET='t1m0:LightCrawler';
const EXCHANGE='silver-500';

const browser=await chromium.launch({headless:true,args:['--mute-audio','--use-gl=angle','--use-angle=swiftshader']});
const context=await browser.newContext({viewport:{width:960,height:640}});
const page=await context.newPage(),errors=[],capture=await createFrameCapture(page,output);
page.on('pageerror',e=>errors.push(String(e)));
// Chromium logs every non-2xx response. The unaffordable card's typed 422 refusal is expected and
// is itself asserted below (exactly one refused command, coded INSUFFICIENT_FUNDS).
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
   events:(body.events??[]).map(e=>e.type)});
  if(response.ok())projection=body.projection??body;
 })();
 receipts.add(work);work.finally(()=>receipts.delete(work)).catch(e=>errors.push(String(e)));
});

/** Popup flow and wallet checkpoints: the parity contract between the two modes. */
const trace=[];
const wallet=(s)=>({silver:s.capture?.inventory?.silver,gold:s.capture?.inventory?.gold});
const mark=(step,s,extra={},withPopup=true)=>{trace.push({step,...(withPopup?{popup:s.activePopup??null}:{}),wallet:wallet(s),...extra});
 console.log(JSON.stringify(trace.at(-1)));};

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

async function until(predicate,label,limit=1200){
 for(let tick=0;tick<limit;tick++){
  const s=await state();
  assert.deepEqual(errors,[],`console/page errors while waiting for ${label}`);
  assert.equal(await recoveryShown(),false,`"Action could not complete" appeared while waiting for ${label}`);
  if(predicate(s))return s;
  if(s.tutorial?.okReady)await page.keyboard.press('Enter');
  else if(s.statusText?.visible)await page.keyboard.press('Enter');
  else if(s.mode==='start'){
   if(s.startup?.phase==='title')await clickNativeLabel(page,'sourceTitleTouchLayer').catch(()=>{});
   else if(s.startup?.phase==='save-select')await clickNativeLabel(page,'sourcePopupButton:slot-1').catch(()=>{});
  }
  await advance(tick%10===0?150:50);
 }
 throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(await state()).slice(0,800)}`);
}

const readyForChoice=s=>s.mode==='battle'&&s.presentation?.state==='awaitingPlayerChoice'&&s.panelVisible&&
 !s.turnOrderAnimating&&!s.activePopup&&s.defeatRecovery?.store==null;

async function chooseCard(level){
 await clickNativeLabel(page,'captureCardHit');
 await until(s=>s.activePopup==='captureChooser','capture chooser');
 await waitNativeLabel(page,`captureCardChoice${level}`);await advance(300);
 const chooser=await state();
 await clickNativeLabel(page,`captureCardChoice${level}`);
 return chooser;
}

try{
 await page.addInitScript(official=>{
  window.advanceTime=()=>Promise.resolve();window.__DIB_TEST_BATTLE_SEED__=777;
  localStorage.setItem('dib.portSettings.v1',JSON.stringify({displayMode:'iphone',sound:0,music:0}));
  if(official){window.__DIB_TEST_WORLD_DEMO__=true;return;}
  window.__DIB_TEST_PLAYER_PROFILE__={heroLevel:30,monsterPartyLevels:[50,50,50],silver:242,gold:117,
   captureCards:{1:0,2:0,3:0},tutorialFlags:['Tutorial0','Tutorial1','Tutorial2','flashTownExit']};
  window.__DIB_TEST_ENCOUNTER__={backgroundKey:'FieldCombat',
   playerTeam:[{shortType:'GoldDragon',level:50},{shortType:'SnakeGod',level:50},{shortType:'SnowPanther',level:50}],
   enemyTeam:[{shortType:'LightCrawler',level:45,currentHp:1}]};
 },official);
 await page.goto(webUrl);if(official)await onlineGate();else await loadLocalContent(page);

 // 1. Battle ready, Light Crawler capturable, playtest wallet.
 let s=await until(readyForChoice,'first player decision');
 assert.deepEqual(wallet(s),{silver:242,gold:117});
 assert(s.capture.adjacentCardTargetIds.includes(TARGET),'Light Crawler must offer a capture card');
 await capture('01-ready.png');mark('ready',s);

 // 2. CardSilver is unaffordable: Cannot Afford stacks over Store category 3. Never a restore.
 const chooser=await chooseCard(2);mark('chooser',chooser);
 s=await until(x=>x.activePopup==='cannotAfford','Cannot Afford popup');
 assert.equal(s.defeatRecovery.store?.category,3,'Cannot Afford must stack over Store category 3');
 assert.equal(s.activeAbilityPath,null,'an unaffordable card must not queue the capture');
 await advance(250);await capture('02-cannot-afford.png');mark('cannotAfford',s,{storeCategory:3});
 await clickNativeLabel(page,'popupButton:Ok');

 // 3. Walk the Currency carousel to the 500-silver exchange and buy it.
 for(let step=0;step<20;step++){
  s=await until(x=>x.activePopup!=='cannotAfford'&&x.defeatRecovery?.store!=null,'Store under the handoff');
  const store=s.defeatRecovery.store;
  if(store.selectedId===EXCHANGE&&Math.abs(store.visualIndex-store.selectedIndex)<0.01)break;
  // Step one on-screen neighbour at a time; far carousel cards are laid out beyond the screen edge.
  const targetIndex=store.selectedIndex+(store.selectedIndex<6?1:-1);
  assert(store.cards.some(c=>c.index===targetIndex&&c.visible),`no visible Store card toward ${EXCHANGE}: ${JSON.stringify(store)}`);
  await clickNativeLabel(page,`store:card:${targetIndex}`);
  for(let i=0;i<40;i++){await advance(50);const now=(await state()).defeatRecovery.store;
   if(Math.abs(now.visualIndex-now.selectedIndex)<0.01)break;}
 }
 assert.equal((await state()).defeatRecovery.store.selectedId,EXCHANGE);
 await capture('03-exchange-selected.png');
 await clickNativeLabel(page,'store:buy');
 await waitNativeLabel(page,'popupButton:Purchase');await capture('04-confirm.png');
 await clickNativeLabel(page,'popupButton:Purchase');
 s=await until(x=>x.defeatRecovery?.store?.balances?.silver===742&&x.defeatRecovery.store.purchasePending===false,'exchange settlement');
 assert.deepEqual(s.defeatRecovery.store.balances,{silver:742,gold:107});
 await advance(300);await capture('05-exchanged.png');mark('exchanged',s,{storeBalances:s.defeatRecovery.store.balances});

 // 4. Close the Store: the same decision resumes with the new balance in the chooser.
 await clickNativeLabel(page,'store:close');
 s=await until(readyForChoice,'decision after the Store closes');
 assert.deepEqual(wallet(s),{silver:742,gold:107});mark('resumed',s);

 // Official edge case (`DIB_STORE_HANDOFF_RELOAD=1`): reload between the exchange and the capture.
 // The reconnected battle is rebuilt from the committed replay, whose `externalSilverCredit` side
 // entry must restore the same wallet and the same pending decision.
 if(official&&process.env.DIB_STORE_HANDOFF_RELOAD==='1'){
  await Promise.all([...receipts]);
  await page.reload();await onlineGate();
  s=await until(readyForChoice,'reconnected decision after the exchange');
  assert.deepEqual(wallet(s),{silver:742,gold:107},'reconnect must restore the exchanged wallet');
  assert(s.capture.adjacentCardTargetIds.includes(TARGET),'reconnect must keep the capture choice');
  await capture('05b-reconnected.png');
 }

 // 5. The same card now buys and the capture resolves; nothing is rejected.
 const second=await chooseCard(2);
 assert.deepEqual(wallet(second),{silver:742,gold:107},'chooser must show the exchanged balance');
 s=await until(x=>x.activeAbilityPath==='Utility.Capture'||x.presentation?.state==='battleEnded'||x.capture?.pendingCapturedIds?.length>0,'capture queued');
 mark('captureQueued',s,{},false);
 s=await until(x=>(readyForChoice(x)&&x.monsters.some(m=>m.id===TARGET))||x.presentation?.state==='battleEnded','capture resolution');
 assert.deepEqual(wallet(s),{silver:492,gold:107});
 await capture('06-captured.png');// Outcome timing (XP popup, enemy reply) depends on the capture roll; the wallet must not.
 mark('captureResolved',s,{},false);

 if(official){
  await Promise.all([...receipts]);
  assert.equal(projection.simulationVersion,'official-game-v29');
  assert.deepEqual({silver:projection.player.silver,gold:projection.player.gold},{silver:492,gold:107});
  const failures=commands.filter(c=>c.status>=400);
  // The only refused command is the unaffordable card itself (typed, pre-mutation).
  assert.deepEqual(failures.map(c=>c.code),['INSUFFICIENT_FUNDS'],JSON.stringify(commands));
  assert(commands.some(c=>c.events.includes('store.purchased')),'the exchange must commit on the authority');
  assert(commands.some(c=>c.events.includes('battle.captureResolved')),'the capture must commit on the authority');
 }
 const result={passed:true,mode:official?'official':'offline',trace,commands,errors};
 fs.writeFileSync(path.join(output,'trace.json'),JSON.stringify(result,null,2));
 if(process.env.DIB_PARITY_REFERENCE){
  const reference=JSON.parse(fs.readFileSync(process.env.DIB_PARITY_REFERENCE,'utf8'));
  assert.deepEqual(trace,reference.trace,'Official handoff flow diverged from the offline reference');
  console.log('capture-store-handoff: Official trace matches the offline reference');
 }
 console.log(`capture-store-handoff ${official?'Official':'Offline'}: PASS`);
}catch(error){
 const message=token?String(error).replaceAll(token,'[redacted]'):String(error);
 fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({error:message,trace,commands,errors,latest:await state().catch(()=>null)},null,2));
 await capture('failure.png').catch(()=>{});
 throw new Error(message);
}finally{await context.close();await browser.close();}
