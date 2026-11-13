// Opt-in, muted: an Official battle started FRESH in this page (not resumed from a save) must keep
// the client's silver equal to the authority's when the enemy spends the player's wallet.
//
// Source: SpendSilverAbilityComponent debits the single UserSavedData wallet whichever side casts
// it (components-full.md §6), so an enemy Abomination's MoneySlap costs the player level*10 silver.
// In a fresh battle the client plays the opening prefix (enemy turns before the first player
// decision) itself from the committed draws, so this is the path a resumed battle never exercises.
//
// Requires the test-only moneySlapFixture.mjs archive/extracted pair: a fresh current authority with
// DIB_GAME_EXTRACTED_DATA=<fixture>/extracted/data, DIB_CONTENT_ARCHIVE=<fixture>/fixture.ipa, and
// DIB_TEST_AUTH_FILE holding an invited login token whose slot-1 is empty. Setup reaches Field 1
// through semantic commands only; the browser then walks into Field 2's fixed Abomination.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {clickNativeLabel} from './nativeLabelInput.mjs';
import {tapPixiLabel} from './pixiInput.mjs';
import {createFrameCapture} from './captureFrame.mjs';

const token=fs.readFileSync(process.env.DIB_TEST_AUTH_FILE,'utf8').trim();
const webUrl=process.env.DIB_WEB_URL??'http://localhost:5173';
const gameUrl=process.env.DIB_GAME_URL??'http://127.0.0.1:8788';
const archive=path.resolve(process.env.DIB_CONTENT_ARCHIVE??'output/money-slap-fixture/fixture.ipa');
const output=path.resolve(process.env.DIB_OUTPUT_DIR??'output/official-money-slap');
fs.mkdirSync(output,{recursive:true});
const redact=value=>String(value).replaceAll(token,'[redacted]');

// ---- Semantic setup: new slot standing on a completed Field 1 (official-collection-save-me) ----
const readiness=await fetch(`${gameUrl}/api/game/readiness`).then(r=>r.json());
assert.equal(readiness.ready,true,`game server is not ready: ${JSON.stringify(readiness)}`);
const sessionResponse=await fetch(`${gameUrl}/api/game/session`,{method:'POST',headers:{'Content-Type':'application/json'},
 body:JSON.stringify({protocolVersion:'game-protocol-v1',loginToken:token,logicPackId:readiness.installedLogicPackIds[0],
  supportedEventVersions:['presentation-events-v1']})});
if(sessionResponse.status!==200)throw new Error(redact(await sessionResponse.text()));
const apiSession=await sessionResponse.json();
assert.equal(apiSession.pack.simulationVersion,'official-game-v29');
assert(!apiSession.slots.some(s=>s.slotId==='slot-1'),'slot-1 must be empty: use a fresh disposable account');
const authHeaders={Authorization:`Bearer ${apiSession.token}`,'Content-Type':'application/json'};
let serial=0,setupProjection;
const execute=async command=>{
 const response=await fetch(`${gameUrl}/api/game/slots/slot-1/commands`,{method:'POST',headers:authHeaders,body:JSON.stringify({
  protocolVersion:'game-protocol-v1',commandId:`browser_money_slap_${String(++serial).padStart(4,'0')}`,
  expectedRevision:setupProjection?.revision??0,
  ...(setupProjection?.decision?.decisionId===undefined?{}:{expectedDecisionId:setupProjection.decision.decisionId}),command})});
 if(response.status!==200)throw new Error(`${command.type} failed: ${await response.text()}`);
 setupProjection=(await response.json()).projection;
};
const targetsFor=(choice,decision)=>{switch(choice.target.kind){
 case 'self':return [decision.actorId];
 case 'allEnemies':return [...decision.enemyTargetIds];
 case 'enemies':return decision.enemyTargetIds.slice(0,choice.target.count);
 case 'mixed':return [...(choice.target.allEnemies?decision.enemyTargetIds:decision.enemyTargetIds.slice(0,choice.target.enemyCount)),
  ...(choice.target.allFriends?decision.friendlyTargetIds:decision.friendlyTargetIds.slice(0,choice.target.friendlyCount))];
 default:throw new Error(`unhandled target shape ${JSON.stringify(choice.target)}`);}};
await execute({type:'slot.create',starterElement:'Water'});
await execute({type:'player.claimDialog',dialogId:'LeslieIntro1'});
await execute({type:'player.claimTutorialFlag',flag:'flashTownExit'});
await execute({type:'world.leaveTown'});
await execute({type:'world.navigate',targetPoiId:'1-1_Turtorial_Hut_1'});
await execute({type:'world.navigate',targetPoiId:'1-1_Field_1'});
for(let turn=0;setupProjection.location.kind==='battle'&&turn<100;turn++){
 const decision=setupProjection.decision;
 assert.equal(decision.type,'battle.playerTurn','setup battle did not settle at a player turn');
 const choice=decision.choices.find(({blockedReasonId,target})=>blockedReasonId===undefined&&['allEnemies','enemies','mixed'].includes(target.kind));
 assert(choice,'setup battle has no usable enemy ability');
 await execute({type:'battle.chooseAbility',battleId:decision.battleId,actorId:decision.actorId,slot:choice.slot,targetIds:targetsFor(choice,decision)});
}
assert.deepEqual(setupProjection.location,{kind:'world',worldId:'World_1-1',poiId:'1-1_Field_1'},'setup did not finish on Field 1');
// v29 claims each constructed battle's `checkTutorials` event itself (the headless Field 1 battle
// took Tutorial0). Claim the rest so this fixture battle is an ordinary later battle with no
// tutorial; battle-opening-tutorial.playwright.mjs covers the first-battle case.
for(const flag of ['Tutorial0','Tutorial1']){
 if(!setupProjection.player.tutorialFlags.includes(flag))await execute({type:'player.claimTutorialFlag',flag});
}
const silverBeforeBattle=setupProjection.player.silver;
console.log(`setup: Field 1 complete, ${silverBeforeBattle} silver`);

// ---- Browser ----
const browser=await chromium.launch({headless:true,args:['--mute-audio','--use-gl=angle','--use-angle=swiftshader']});
const context=await browser.newContext({viewport:{width:960,height:640}});
const page=await context.newPage(),errors=[],capture=await createFrameCapture(page,output);
page.on('pageerror',e=>errors.push(String(e)));
page.on('console',m=>{if(m.type()==='error'&&!m.text().includes('favicon'))errors.push(m.text());});
const state=()=>page.evaluate(()=>JSON.parse(window.render_game_to_text()));
const advance=async(ms=100)=>{await page.evaluate(ms=>window.advanceTime(ms),ms);await page.waitForTimeout(5);};
let projection;const receipts=new Set(),commands=[];
page.on('response',response=>{
 const pathname=new URL(response.url()).pathname;
 if(!/\/api\/game\/slots\/slot-1\/(commands|bootstrap)$/.test(pathname))return;
 const work=(async()=>{const body=await response.json();
  if(pathname.endsWith('/commands'))commands.push({status:response.status(),type:response.request().postDataJSON()?.command?.type??null});
  if(response.ok())projection=body.projection??body;})();
 receipts.add(work);work.finally(()=>receipts.delete(work)).catch(e=>errors.push(String(e)));
});
async function until(predicate,label,limit=1500){
 for(let tick=0;tick<limit;tick++){
  const s=await state();
  assert.deepEqual(errors,[],`console/page errors while waiting for ${label}`);
  assert.equal(await page.locator('.official-recovery').isVisible(),false,`"Action could not complete" while waiting for ${label}`);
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
const checkpoints=[];
/** The client's retained wallet and its battle copy must both equal the committed projection. */
async function assertWalletParity(label,s){
 await Promise.all([...receipts]);
 const row={label,server:projection.player.silver,client:s.player?.silver,battle:s.capture?.inventory?.silver??null};
 checkpoints.push(row);console.log(JSON.stringify(row));
 assert.equal(row.client,row.server,`${label}: client silver disagrees with the authority`);
 if(row.battle!==null)assert.equal(row.battle,row.server,`${label}: battle wallet disagrees with the authority`);
}
const readyForChoice=s=>s.mode==='battle'&&s.presentation?.state==='awaitingPlayerChoice'&&s.panelVisible&&!s.turnOrderAnimating&&!s.activePopup;

try{
 await page.addInitScript(()=>{window.advanceTime=()=>Promise.resolve();window.__DIB_TEST_WORLD_DEMO__=true;
  localStorage.setItem('dib.portSettings.v1',JSON.stringify({displayMode:'iphone',textResolutionMode:'modern',sound:0,music:0}));});
 await page.goto(webUrl);
 await page.locator('input[name="asset-archive"]').setInputFiles(archive);
 await page.getByLabel('Online (Beta)',{exact:true}).check();
 await page.getByLabel('Login token').fill(token);
 await page.getByRole('button',{name:'Log in',exact:true}).click();
 await page.locator('.content-gate__login-status--success').waitFor({timeout:60000});
 await page.locator('.content-gate__rights input').check();
 await page.getByRole('button',{name:'Play Online',exact:true}).click();
 await page.waitForFunction(()=>typeof window.render_game_to_text==='function');

 let s=await until(x=>x.mode==='world'&&!x.locked&&!x.walking&&x.tutorial===undefined&&x.selectablePois?.includes('1-1_Field_2'),'world at Field 1');
 await assertWalletParity('world before battle',s);
 assert.equal(s.player.silver,silverBeforeBattle);
 const field=s.pois.find(p=>p.name==='1-1_Field_2');
 const flag=await page.evaluate(({x,y})=>{
  const app=window.__PIXI_APP__,stack=[app.stage];
  while(stack.length){const node=stack.pop();
   if(node?.children?.length>=2&&Math.abs(node.position?.x-x)<0.01&&Math.abs(node.position?.y-y)<0.01){
    const sprite=node.children[1],b=sprite?.getBounds?.();
    if(sprite?.visible&&b?.width>0&&b?.height>0){const box=app.canvas.getBoundingClientRect();
     return {x:box.x+(b.x+b.width/2)*box.width/app.screen.width,y:box.y+(b.y+b.height/2)*box.height/app.screen.height};}}
   if(node?.children)stack.push(...node.children);}
  return null;
 },field.mapPosition);
 assert(flag,'Field 2 has no state flag to tap');
 await page.mouse.move(flag.x,flag.y);await page.mouse.down();await advance(16);await page.mouse.up();

 // 1. The fresh battle's opening: the fast Abomination acts first and MoneySlaps the wallet. The
 // opening may even wipe the party, in which case the defeat popup is the first decision.
 const openingSettled=x=>readyForChoice(x)||(x.mode==='battle'&&x.presentation?.state==='battleEnded'&&x.postBattleButtons?.length>0);
 s=await until(openingSettled,'first decision of the fresh battle',3000);
 assert(s.monsters.some(m=>m.id.includes('Abomination')),'the fixed Abomination encounter did not start');
 await capture('01-first-decision.png');
 await assertWalletParity(readyForChoice(s)?'first decision':'opening defeat',s);
 assert(projection.player.silver<silverBeforeBattle,'the opening prefix must have spent silver (MoneySlap)');
 const enemy=s.monsters.find(m=>m.id.includes('Abomination'));
 console.log(`opening spent ${silverBeforeBattle-projection.player.silver} silver (Abomination level ${enemy.level})`);

 // 2. Each later enemy MoneySlap arrives in a committed event batch; the client must track it.
 let decisions=1;
 for(let i=0;i<400&&decisions<5;i++){
  s=await state();
  assert.deepEqual(errors,[]);
  if(s.mode!=='battle'||s.presentation?.state==='battleEnded')break;
  if(s.activePopup==='confirmSkip'){await page.mouse.move(0,0);await clickText('Yes');}
  else if(readyForChoice(s)){
   if(i>0){decisions++;await assertWalletParity(`decision ${decisions}`,s);}
   await tapPixiLabel(page,'secondary:delay');
  }else if(s.statusText?.visible)await page.keyboard.press('Enter');
  await advance(500);
 }
 await capture('02-later.png');

 // 3. Leave the battle (defeat or the decision cap) and settle back on the map.
 for(let i=0;i<600;i++){
  s=await state();
  if(['world','town'].includes(s.mode)&&!s.locked)break;
  if(s.activePopup==='confirmSkip')await clickText('Yes');
  else if(s.mode==='battle'&&s.presentation?.state==='battleEnded'&&s.postBattleButtons?.length){
   await clickNativeLabel(page,`popupButton:${s.postBattleButtons.find(b=>b.label!=='Yes')?.label??s.postBattleButtons[0].label}`).catch(()=>{});
  }else if(readyForChoice(s))await tapPixiLabel(page,'secondary:delay');
  else if(s.tutorial?.okReady||s.statusText?.visible)await page.keyboard.press('Enter');
  await advance(500);
 }
 s=await until(x=>['world','town'].includes(x.mode)&&!x.locked,'map after the battle',2000);
 await advance(500);await capture('03-after.png');
 await assertWalletParity('after the battle',s);
 assert(decisions>=2||projection.player.silver<silverBeforeBattle,'the battle produced no wallet checkpoints');
 fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:true,silverBeforeBattle,checkpoints,commands},null,2));
 console.log('official-money-slap: PASS');
}catch(error){
 fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({error:redact(error),checkpoints,commands,errors,latest:await state().catch(()=>null)},null,2));
 await capture('failure.png').catch(()=>{});
 throw new Error(redact(error));
}finally{await context.close();await browser.close();}

async function clickText(text){
 const point=await page.evaluate(wanted=>{
  const app=window.__PIXI_APP__,stack=[app.stage];let found=null;
  while(stack.length){const node=stack.pop();
   if(node?.text===wanted&&node.visible&&node.renderable){const b=node.getBounds();found={x:b.x+b.width/2,y:b.y+b.height/2};}
   if(node?.children)stack.push(...node.children);}
  if(!found)return null;const box=app.canvas.getBoundingClientRect();
  return {x:box.x+found.x*box.width/app.screen.width,y:box.y+found.y*box.height/app.screen.height};
 },text);
 assert(point,`missing visible text ${text}`);await page.mouse.click(point.x,point.y);
}
