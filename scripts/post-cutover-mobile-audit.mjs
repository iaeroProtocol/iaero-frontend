import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {xiaeroFixture} from './xiaero-fixture.mjs';
const url=process.env.PREVIEW_URL??'http://127.0.0.1:4381',stage=process.env.MOBILE_AUDIT_STAGE??'baseline';
assert.equal(new URL(url).hostname,'127.0.0.1');
const base=process.env.MOBILE_AUDIT_OUTPUT??'artifacts/post-cutover-mobile';
const output=resolve(base,stage);await mkdir(output,{recursive:true});
const results=[],flows=[];
for(const width of [320,390,430,768]){
 const f=await xiaeroFixture(url,{viewport:{width,height:width<500?844:1024},isMobile:width<500,hasTouch:true,deviceScaleFactor:1}),{page,state,browser,errors,external,writes}=f;
 state.blockTimestamp=BigInt(Math.floor(Date.now()/1000));page.setDefaultTimeout(20000);
 const nav=async()=>await page.getByRole('navigation',{name:'Main navigation',exact:true}).isVisible()?page.getByRole('navigation',{name:'Main navigation',exact:true}):page.getByRole('navigation',{name:'Mobile navigation',exact:true});
 const go=async name=>{await(await nav()).getByRole('link',{name,exact:true}).click();await page.getByRole('heading',{level:1}).waitFor();};
 async function inspect(name,screenshot=false){
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
  const measurement=await page.evaluate(()=>{
   const dialog=document.querySelector('[role=dialog]'),root=dialog??document.querySelector('.app');
   const shown=e=>{const s=getComputedStyle(e);return s.display!=='none'&&s.visibility!=='hidden'&&e.getClientRects().length>0&&!e.closest('[aria-hidden=true]');};
   const label=e=>(e.getAttribute('aria-label')??e.getAttribute('placeholder')??e.textContent??'').trim().replace(/\s+/g,' ').slice(0,90);
   const controls=[...root.querySelectorAll('button,input:not([type=hidden]),select,summary,nav a,.legacy-help-banner a')].filter(shown);
   const smallTargets=controls.flatMap(e=>{const t=e.matches('input[type=checkbox]')?e.closest('label')??e:e,r=t.getBoundingClientRect();return r.width<43.5||r.height<43.5?[{label:label(e),width:+r.width.toFixed(1),height:+r.height.toFixed(1),class:e.className}]:[];});
   const smallInputs=controls.filter(e=>e.matches('input:not([type=checkbox]),select,textarea')&&parseFloat(getComputedStyle(e).fontSize)<16).map(e=>({label:label(e),font:getComputedStyle(e).fontSize}));
   const clipped=controls.filter(e=>{const r=e.getBoundingClientRect();return r.left<-1||r.right>innerWidth+1;}).map(e=>label(e));
   const box=dialog?.getBoundingClientRect(),navigation=document.querySelector('.mobile-nav'),nr=navigation?.getBoundingClientRect();
   return {horizontalOverflow:document.documentElement.scrollWidth>innerWidth+1,dialogOverflow:!!dialog&&(dialog.scrollWidth>dialog.clientWidth+1||box.width>innerWidth+1||box.height>visualViewport.height+1),smallTargets,smallInputs,clipped,dialog:!!dialog,viewport:{width:innerWidth,height:innerHeight,visualHeight:visualViewport.height},nav:nr?{height:nr.height,width:nr.width,visible:shown(navigation)}:undefined};
  });
  results.push({width,name,...measurement});
  if(screenshot){await page.evaluate(()=>document.activeElement?.blur());await page.screenshot({path:resolve(output,width+'-'+name+'.png'),fullPage:!measurement.dialog,animations:'disabled'});if(name==='stake-disconnected')await page.screenshot({path:resolve(output,width+'-first-screen.png'),fullPage:false,animations:'disabled'});}
 }
 try{
  await page.goto(url);await page.getByRole('heading',{level:1,name:/Your stake/}).waitFor();await page.getByText('Connected to Base',{exact:true}).waitFor();await inspect('stake-disconnected',width===390);
  await page.getByRole('button',{name:'Connect wallet',exact:true}).click();await page.getByRole('button',{name:'Test Browser Wallet',exact:true}).waitFor();await inspect('wallet-dialog',width===390);await page.getByRole('button',{name:'Test Browser Wallet',exact:true}).click();await page.getByRole('button',{name:'Claim USDC',exact:true}).waitFor();await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Claim USDC'&&!b.disabled));
  await inspect('stake-connected',width===390);await page.getByRole('tab',{name:'Auto-compound',exact:true}).click();await inspect('compound',width===390);await page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('1');await page.getByRole('button',{name:'Review stake',exact:true}).click();await page.getByRole('dialog').waitFor();await inspect('stake-review',width===390);await f.close();
  await page.getByText('Withdraw & manage',{exact:true}).click();await inspect('withdraw-controls');
  if(width<500){
   await page.getByRole('textbox',{name:'Staking amount',exact:true}).focus();await page.setViewportSize({width,height:420});await inspect('short-viewport-input',width===390);await page.getByRole('textbox',{name:'Staking amount',exact:true}).scrollIntoViewIfNeeded();assert(await page.getByRole('textbox',{name:'Staking amount',exact:true}).isVisible());await page.getByRole('textbox',{name:'Staking amount',exact:true}).blur();await page.setViewportSize({width,height:844});
  }
  for(const name of ['Overview','LIQ','Portfolio','Get iAERO']){await go(name);if(name==='LIQ')await page.locator('.post-liq-body').waitFor();await inspect(name.toLowerCase().replaceAll(' ','-'),width===390);}
  await go('Stake & claim');await page.getByRole('link',{name:'Visit Legacy',exact:true}).click();await page.getByRole('heading',{level:1,name:/Your old rewards/}).waitFor();await inspect('legacy-hub',width===390);
  await page.getByRole('button',{name:'Find my legacy rewards',exact:true}).click();await page.getByRole('heading',{name:'Previous rewards.',exact:true}).waitFor();await inspect('legacy-rewards',width===390);await f.close();await page.getByRole('button',{name:'Manage previous stake',exact:true}).click();await page.getByRole('button',{name:'Withdraw old iAERO',exact:true}).waitFor();await inspect('legacy-withdraw',width===390);
  if(width<500){await page.setViewportSize({width,height:420});await inspect('legacy-short-dialog',width===390);await page.setViewportSize({width,height:844});}
  await f.close();await page.getByRole('button',{name:'Open old AutoVault',exact:true}).click();await page.getByRole('button',{name:'Claim old AutoVault USDC',exact:true}).waitFor();await inspect('legacy-autovault',width===390);await f.close();
  if(width<500){await page.setViewportSize({width:844,height:390});await page.goto(url+'/#earn');await page.getByRole('heading',{level:1,name:/Your stake/}).waitFor();await inspect('landscape');}
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.equal(writes.length,0);flows.push({width,status:'PASS',errors,external,writes:writes.length});console.log('MOBILE_FLOW',width,'PASS');
 }catch(error){await page.screenshot({path:resolve(output,width+'-FAILURE.png'),fullPage:true});await writeFile(resolve(output,'FAILURE.json'),JSON.stringify({status:'FAIL',width,error:String(error),stack:error.stack,results,flows},null,2)+'\n');throw error;}finally{await browser.close();}
}
const issues=results.filter(r=>r.horizontalOverflow||r.dialogOverflow||r.clipped.length||(r.smallTargets.length||r.smallInputs.length));
const report={status:stage==='baseline'?'MEASURED':issues.length?'FAIL':'PASS',stage,scope:'Chromium touch/device emulation and shortened visual viewports, not physical iOS/Safari or an operating-system keyboard. Wallets/API calls mocked; no signatures or transactions.',results,flows,summary:{scenarios:results.length,overflow:results.filter(r=>r.horizontalOverflow||r.dialogOverflow).length,smallTargets:results.reduce((n,r)=>n+r.smallTargets.length,0),smallInputs:results.reduce((n,r)=>n+r.smallInputs.length,0),clippedControls:results.reduce((n,r)=>n+r.clipped.length,0)}};
await writeFile(resolve(output,'RESULT.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report.summary));if(stage!=='baseline')assert.deepEqual(issues,[],'Mobile sizing/layout issues remain; inspect RESULT.json');
