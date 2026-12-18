import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {formatUnits} from 'viem';
import {xiaeroFixture} from './xiaero-fixture.mjs';
const url=process.env.PREVIEW_URL??'http://127.0.0.1:4339';assert.equal(new URL(url).hostname,'127.0.0.1');
const out=resolve('artifacts/migration-browser');await mkdir(out,{recursive:true});
const {page,browser,state,s:xiState,writes,unit,errors,external,go,connect,openLegacy,close}=await xiaeroFixture(url),checks=[];
const record=name=>checks.push({name,pass:true});
let releaseRefresh;
const dialog=()=>page.getByRole('dialog');
const openMigration=()=>page.getByRole('region',{name:'Staking migration deadline',exact:true}).getByRole('button',{name:'Migrate your stake',exact:true}).click();
const ready=()=>dialog().getByText('New staking and compounding are open and verified.',{exact:true}).waitFor();
const recheck=()=>dialog().getByRole('button',{name:'Recheck migration readiness',exact:true}).click();
const migrateAfterClaim=async()=>{
  await dialog().getByRole('region',{name:'Migrate after claiming',exact:true}).waitFor();
  const before=writes.length;await dialog().getByRole('button',{name:'Migrate your stake',exact:true}).click();
  await dialog().getByRole('heading',{name:'Move your stake to xiAERO.',exact:true}).waitFor();await ready();assert.equal(writes.length,before,'migration CTA sends no transaction');
};
try{
  await page.goto(url);await page.getByText('Connected to Base',{exact:true}).waitFor();
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:950});
    for(const name of ['Overview','Earn','Deposit','Get iAERO','Portfolio']){await go(name);const banner=page.getByRole('region',{name:'Staking migration deadline',exact:true});await banner.getByRole('heading',{name:'Migrate before 12 November · 00:01 UTC.',exact:true}).waitFor();assert.equal(await banner.count(),1);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,name+' overflow '+width);}
  }
  record('one prominent deadline banner on all five pages at desktop, 390px and 320px');
  await page.setViewportSize({width:1440,height:1050});await connect();await openMigration();await ready();assert.equal(writes.length,0);
  state.blockTimestamp=BigInt(Date.parse('2026-11-04T23:59:00Z')/1000);await recheck();await dialog().getByText(/Migration opens after/).waitFor();assert.equal(await dialog().getByRole('button',{name:'Review legacy withdrawal',exact:true}).isDisabled(),true);
  state.blockTimestamp=BigInt(Date.parse('2026-11-05T00:02:00Z')/1000);xiState.paused=true;await recheck();await dialog().getByText(/New staking is not open/).waitFor();assert.equal(await dialog().getByRole('button',{name:'Review AutoVault withdrawal',exact:true}).isDisabled(),true);assert.equal(writes.length,0);
  xiState.paused=false;await recheck();await ready();record('migration waits for the opening date and verified unpaused core and vault');
  await dialog().getByRole('textbox',{name:'Legacy iAERO to migrate',exact:true}).fill('5');await dialog().getByRole('button',{name:'Review legacy withdrawal',exact:true}).click();
  xiState.paused=true;await dialog().getByRole('button',{name:'Confirm in wallet',exact:true}).click();await dialog().getByRole('alert').filter({hasText:'New staking is not open'}).waitFor();assert.equal(writes.length,0);assert.equal(state.principal,20n*unit);
  xiState.paused=false;await dialog().getByRole('button',{name:'Confirm in wallet',exact:true}).click();await page.getByRole('heading',{name:'Transaction complete',exact:true}).waitFor();assert.equal(writes.at(-1).name,'unstake');assert.equal(writes.at(-1).args[0],5n*unit);await dialog().getByRole('button',{name:'Continue migration',exact:true}).click();await ready();record('destination is rechecked after review; only the explicitly reviewed legacy amount is withdrawn');
  await dialog().getByRole('textbox',{name:'Legacy AutoVault shares to migrate',exact:true}).fill('1');await dialog().getByRole('button',{name:'Review AutoVault withdrawal',exact:true}).click();await dialog().getByRole('button',{name:'Confirm in wallet',exact:true}).click();await page.getByRole('heading',{name:'Transaction complete',exact:true}).waitFor();assert.equal(writes.at(-1).name,'withdraw');assert.equal(writes.at(-1).args[0],unit);assert.equal(state.autoShares,2n*unit);await dialog().getByRole('button',{name:'Continue migration',exact:true}).click();await ready();record('legacy AutoVault shares can be redeemed and the guide resumes after confirmation');
  await dialog().getByRole('button',{name:'Continue to new staking',exact:true}).click();await page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();await page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('6');const beforeStake=writes.length;await page.getByRole('button',{name:'Review stake',exact:true}).click();assert.equal(writes.length,beforeStake);await dialog().getByRole('button',{name:'Confirm in wallet',exact:true}).click();await page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();assert.equal(writes.at(-1).name,'stake');assert.equal(writes.at(-1).args[0],6n*unit);await close();record('withdrawal leads to a separately reviewed new xiAERO stake without repeating the withdrawal');
  await openLegacy();await dialog().getByRole('button',{name:'Claim all',exact:true}).click();await dialog().getByRole('button',{name:'Confirm in wallet',exact:true}).click();await page.getByRole('heading',{name:'Transaction complete',exact:true}).waitFor();await migrateAfterClaim();await close();record('plain claim completion opens migration without repeating the claim');
  for(const [button,staked] of [['Claim & convert to USDC',false],['Claim, compound & stake',true]]){
    state.usdcReward=2000000n;state.previousUsdc=1000000n;state.nativeReward=0n;
    await page.getByRole('button',{name:'Refresh live contract data',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('[aria-label="Refresh live contract data"]').disabled);
    await openLegacy();await dialog().getByRole('button',{name:button,exact:true}).click();await dialog().getByRole('button',{name:'Claim selected rewards in wallet',exact:true}).click();if(!staked){await page.getByRole('heading',{name:'Your rewards, put to work.',exact:true}).waitFor();await migrateAfterClaim();await close();record(button+' completion opens migration even when the claim is already USDC');continue;}await dialog().getByRole('button',{name:'Clear selection',exact:true}).waitFor();
    await dialog().getByRole('button',{name:'Clear selection',exact:true}).click();await dialog().getByRole('checkbox',{name:/^Select USDC /}).check();await dialog().getByRole('textbox',{name:/^Amount of USDC /}).fill('1');
    await dialog().getByRole('button',{name:/^Review 1 token/}).click();await dialog().getByRole('button',{name:'Confirm sweep in wallet',exact:true}).click();await page.getByRole('heading',{name:'Your rewards, put to work.',exact:true}).waitFor();
    if(staked)await dialog().getByRole('heading',{name:'Sweep output staked',exact:true}).waitFor();
    await migrateAfterClaim();await close();record(button+' completion opens migration without repeating completed transactions');
  }
  const freshPrincipal=state.principal+3n*unit;state.principal=freshPrincipal;state.receipts+=3n*unit;state.holdBootstrap=new Promise(resolve=>{releaseRefresh=resolve;});await page.getByRole('button',{name:'Refresh live contract data',exact:true}).click();await openMigration();await ready();await dialog().locator('.migration-position').first().getByRole('button',{name:'MAX',exact:true}).click();assert.equal(await dialog().getByRole('textbox',{name:'Legacy iAERO to migrate',exact:true}).inputValue(),formatUnits(freshPrincipal,18));assert.equal(await dialog().getByRole('button',{name:'Review legacy withdrawal',exact:true}).isEnabled(),true);releaseRefresh();state.holdBootstrap=undefined;await close();record('fresh migration reads include newly compounded principal while the page-wide reward refresh is still pending');
  await openMigration();await ready();await page.setViewportSize({width:320,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:resolve(out,'migration-320.png'),fullPage:true});await close();
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);record('migration controls fit mobile and produce no browser exceptions or external requests');
  await writeFile(resolve(out,'RESULT.json'),JSON.stringify({status:'PASS',scope:'Mocked wallet and RPC; no real chain transaction',checks,writes:writes.map(w=>({name:w.name,to:w.to})),errors,external},null,2)+'\n');console.log(JSON.stringify({status:'PASS',checks:checks.length,writes:writes.length}));
}catch(error){await page.screenshot({path:resolve(out,'FAILURE.png'),fullPage:true});await writeFile(resolve(out,'FAILURE.txt'),error.stack+'\n');throw error;}finally{releaseRefresh?.();await browser.close();}
