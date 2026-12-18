import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {maxUint256} from 'viem';
import {liveFixture} from './live-fixture.mjs';

const origin=process.env.PREVIEW_URL??'http://127.0.0.1:4337',host=new URL(origin).hostname;
assert.ok(['127.0.0.1','app.iaero.finance','existing-staking-20261102.iaero-frontend.pages.dev'].includes(host));
const output=process.env.STAKING_BROWSER_OUTPUT??'artifacts/existing-staking-browser';await mkdir(output,{recursive:true});
const checks=[];
for(const width of [1440,390,320]){
 const f=await liveFixture({viewport:{width,height:width<500?844:1050}},origin),{page,state,boot,registry,writes,unit}=f;
 page.setDefaultTimeout(20000);
 const record=name=>checks.push({width,name,pass:true});
 const card=()=>page.getByRole('article',{name:'Current iAERO staking',exact:true});
 const refresh=async()=>{await page.getByRole('button',{name:'Refresh live contract data',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('[aria-label="Refresh live contract data"]').disabled);};
 const complete=async()=>{await page.getByRole('button',{name:'Confirm in wallet',exact:true}).click();await page.getByRole('heading',{name:'Transaction complete',exact:true}).waitFor();await page.getByRole('dialog').getByRole('button',{name:'Close dialog',exact:true}).click();};
 try{
  await page.goto(origin);await page.getByText('Connected to Base',{exact:true}).waitFor();await f.go('Earn');await card().waitFor();
  assert.equal(await card().getByRole('button',{name:'Connect your wallet',exact:true}).isEnabled(),true);assert.equal(writes.length,0);
  assert.equal(await page.getByRole('link',{name:'View current staking contract',exact:true}).getAttribute('href'),'https://basescan.org/address/'+registry.legacy.epochDistributor);
  record('Disconnected Earn exposes the current contract and requires a wallet connection');
  await card().getByRole('button',{name:'Connect your wallet',exact:true}).click();await page.getByRole('button',{name:'Test Browser Wallet',exact:true}).click();await page.getByRole('button',{name:'0x1111…1111',exact:true}).waitFor();
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Review stake'&&!b.disabled));
  await card().getByRole('textbox',{name:'iAERO to stake',exact:true}).fill('1.25');await card().getByRole('button',{name:'Review stake',exact:true}).click();
  assert.equal(writes.length,0);assert.match(await page.getByRole('dialog').innerText(),/Unlimited allowance if needed/);await complete();
  assert.deepEqual(writes.map(w=>w.name),['approve','stake']);assert.equal(writes[0].to.toLowerCase(),registry.legacy.iAERO.toLowerCase());assert.equal(writes[0].args[0].toLowerCase(),registry.legacy.epochDistributor.toLowerCase());assert.equal(writes[0].args[1],maxUint256);assert.equal(writes[1].to.toLowerCase(),registry.legacy.epochDistributor.toLowerCase());assert.equal(writes[1].args[0],125n*unit/100n);assert.equal(state.principal,2125n*unit/100n);
  record('Reviewed stake approves unlimited iAERO for the current pool and stakes only the exact amount');
  await card().getByRole('textbox',{name:'iAERO to stake',exact:true}).fill('2.5');await card().getByRole('button',{name:'Review stake',exact:true}).click();await complete();assert.deepEqual(writes.map(w=>w.name),['approve','stake','stake']);assert.equal(writes[2].args[0],25n*unit/10n);
  record('A second larger stake reuses the unlimited allowance');
  await card().getByRole('tab',{name:'Withdraw',exact:true}).click();await card().getByRole('textbox',{name:'iAERO to withdraw',exact:true}).fill('0.5');const rewards=[state.usdcReward,state.previousUsdc];await card().getByRole('button',{name:'Review withdrawal',exact:true}).click();await complete();assert.equal(writes.at(-1).name,'unstake');assert.equal(writes.at(-1).args[0],unit/2n);assert.deepEqual([state.usdcReward,state.previousUsdc],rewards);
  record('Partial withdrawal uses the existing contract and preserves unclaimed rewards');
  state.receipts=unit;await refresh();await card().getByRole('textbox',{name:'iAERO to withdraw',exact:true}).fill('2');assert.equal(await card().getByRole('button',{name:'Review withdrawal',exact:true}).isDisabled(),true);await card().getByText(/Your stiAERO receipt balance limits/).waitFor();state.receipts=state.principal;
  record('Withdrawal review respects receipt shortfalls');
  await card().getByRole('tab',{name:'Stake iAERO',exact:true}).click();state.legacyPaused=true;boot.legacyPaused=true;await refresh();assert.equal(await card().getByRole('button',{name:'Review stake',exact:true}).isDisabled(),true);state.legacyPaused=false;boot.legacyPaused=false;
  state.legacyPauseUnreadable=true;await refresh();assert.equal(await card().getByRole('button',{name:'Review stake',exact:true}).isDisabled(),true);state.legacyPauseUnreadable=false;await refresh();assert.equal(await card().getByRole('button',{name:'Review stake',exact:true}).isEnabled(),true);
  record('Paused or unreadable staking remains blocked and recovers after a successful refresh');
  const before=writes.length;await page.evaluate(()=>window.testWallet.changeChain('0x1'));const baseSwitch=card().getByRole('button',{name:'Switch to Base',exact:true});await baseSwitch.waitFor();assert.equal(await baseSwitch.isEnabled(),true);assert.equal(writes.length,before);await baseSwitch.click();await card().getByRole('button',{name:'Review stake',exact:true}).waitFor();assert.equal(writes.length,before);
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Review stake'&&!b.disabled));
  record('Wrong-network staking is blocked until the wallet returns to Base');
  await page.getByRole('button',{name:'Manage staking rewards',exact:true}).click();await page.getByRole('button',{name:'Claim all',exact:true}).waitFor();await f.close();assert.equal(await page.getByRole('button',{name:'AutoVault USDC',exact:true}).count(),0);
  record('Existing rewards remain accessible and the undeployed replacement is unavailable');
  await page.screenshot({path:output+'/'+width+'-current-staking.png',fullPage:true});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
  record('Current staking fits the viewport without browser errors or unexpected requests');
 }catch(error){await page.screenshot({path:output+'/'+width+'-failure.png',fullPage:true});throw error;}finally{await f.browser.close();}
}
await writeFile(output+'/RESULT.json',JSON.stringify({status:'PASS',origin,checks,scope:'Compiled frontend with mocked wallet and RPC; no real signature or transaction'},null,2)+'\n');console.log(JSON.stringify({status:'PASS',checks:checks.length}));
