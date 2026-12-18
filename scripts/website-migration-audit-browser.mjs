import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {xiaeroFixture} from './xiaero-fixture.mjs';
const url=process.env.PREVIEW_URL??'http://127.0.0.1:4340';assert.equal(new URL(url).hostname,'127.0.0.1');
const out=resolve(process.env.AUDIT_OUTPUT??'artifacts/website-migration-audit');await mkdir(out,{recursive:true});
const checks=[];
async function run(name,test,setup){
 const f=await xiaeroFixture(url);f.page.setDefaultTimeout(7000);
 try{await setup?.(f);await f.page.goto(url);await f.connect();await test(f);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);if(['earn-refreshes-after-migration','overview-and-portfolio-new-pool-balances','late-migration-remains-available'].includes(name))await f.page.screenshot({path:resolve(out,name+'.png'),fullPage:true});checks.push({name,status:'PASS'});console.log('PASS:',name);}
 catch(error){checks.push({name,status:'FAIL',error:error.message});await f.page.screenshot({path:resolve(out,name+'-failure.png'),fullPage:true});console.log('FAIL:',name,error.message.slice(0,500));}
 finally{f.release?.();await f.browser.close();}
}
await run('earn-refreshes-after-migration',async f=>{
 const {page,go,writes}=f;await go('Earn');await page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();await page.getByRole('button',{name:'Use available balance',exact:true}).click();assert.equal(await page.getByRole('textbox',{name:'Staking amount',exact:true}).inputValue(),'100');
 await page.getByRole('region',{name:'Staking migration deadline',exact:true}).getByRole('button',{name:'Migrate your stake',exact:true}).click();await page.getByText('New staking and compounding are open and verified.',{exact:true}).waitFor();
 await page.getByRole('textbox',{name:'Legacy iAERO to migrate',exact:true}).fill('5');await page.getByRole('button',{name:'Review legacy withdrawal',exact:true}).click();await page.getByRole('button',{name:'Confirm in wallet',exact:true}).click();await page.getByRole('heading',{name:'Transaction complete',exact:true}).waitFor();await page.getByRole('button',{name:'Continue migration',exact:true}).click();await page.getByText('New staking and compounding are open and verified.',{exact:true}).waitFor();await page.getByRole('button',{name:'Continue to new staking',exact:true}).click();
 await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Use available balance'&&!b.disabled));await page.getByRole('button',{name:'Use available balance',exact:true}).click();assert.equal(await page.getByRole('textbox',{name:'Staking amount',exact:true}).inputValue(),'105','Earn must include the just-withdrawn principal without a manual refresh');assert.equal(writes.at(-1).name,'unstake');
});
await run('claim-independent-of-stake-input',async f=>{
 await f.go('Earn');await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('not-an-amount');
 for(const label of ['Claim USDC','Claim exit USDC']){await f.page.getByRole('button',{name:label,exact:true}).click();await f.page.getByRole('heading',{name:'Review your staking action',exact:true}).waitFor();assert.equal(f.writes.length,0);await f.close();}
});
await run('portfolio-includes-new-stakes',async f=>{
 await f.go('Portfolio');await f.page.getByText('xiAERO staking',{exact:true}).waitFor();await f.page.getByText('aXiAERO compounding',{exact:true}).waitFor();await f.page.getByRole('region',{name:'Your portfolio summary',exact:true}).locator('.portfolio-principal h2').filter({hasText:'153.00'}).waitFor();
 const row=f.page.locator('[data-position="wallet"]');await row.getByRole('button',{name:'Stake',exact:true}).click();await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();assert.equal(f.writes.length,0);
});
await run('configuration-loading-does-not-offer-legacy-stake',async f=>{
 const gate=new Promise(resolve=>{f.release=resolve;});await f.page.route('**/xiaero-config.json',async route=>{await gate;try{await route.fulfill({json:f.d});}catch{}});
 await f.go('Earn');await f.page.waitForTimeout(300);assert.equal(await f.page.getByRole('button',{name:'Review stake',exact:true}).count(),0,'Wait for deployment selection before offering an executable staking route');assert.equal(f.writes.length,0);f.release();await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();
});
await run('configuration-failure-and-retry',async f=>{
 let unavailable=true;await f.page.route('**/xiaero-config.json',route=>unavailable?route.fulfill({status:503,json:{error:'Unavailable'}}):route.fulfill({json:f.d}));
 await f.go('Earn');await f.page.getByRole('button',{name:'Retry staking connection',exact:true}).waitFor();assert.equal(await f.page.getByRole('button',{name:'Review stake',exact:true}).count(),0);
 await f.page.getByRole('button',{name:'Previous stakes and rewards',exact:true}).click();await f.page.getByRole('heading',{name:'Previous rewards.',exact:true}).waitFor();await f.close();
 unavailable=false;await f.page.getByRole('button',{name:'Retry staking connection',exact:true}).click();await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();assert.equal(f.writes.length,0);
});
await run('ambiguous-configuration-never-selects-legacy',async f=>{
 await f.page.route('**/xiaero-config.json',route=>route.fulfill({json:{...f.d,enabled:'false'}}));await f.go('Earn');await f.page.getByRole('button',{name:'Retry staking connection',exact:true}).waitFor();assert.equal(await f.page.getByRole('button',{name:'Review stake',exact:true}).count(),0);assert.equal(f.writes.length,0);
});
await run('exact-stake-precision',async f=>{
 await f.go('Earn');await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('0.0000000000000000001');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await f.page.getByText(/^Enter an amount with up to 18 decimal places[.]/).waitFor();assert.equal(await f.page.getByRole('heading',{name:'Review your staking action',exact:true}).count(),0);assert.equal(f.writes.length,0);
});
await run('wallet-change-clears-migration-and-staking-amounts',async f=>{
 await f.go('Earn');await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');await f.page.evaluate(()=>window.testWallet.changeAccount('0x2222222222222222222222222222222222222222'));await f.page.waitForFunction(()=>document.querySelector('[aria-label="Staking amount"]')?.value==='');
 await f.page.getByRole('region',{name:'Staking migration deadline',exact:true}).getByRole('button',{name:'Migrate your stake',exact:true}).click();await f.page.getByText('New staking and compounding are open and verified.',{exact:true}).waitFor();await f.page.getByRole('textbox',{name:'Legacy iAERO to migrate',exact:true}).fill('5');await f.page.getByRole('textbox',{name:'Legacy AutoVault shares to migrate',exact:true}).fill('1');await f.page.evaluate(()=>window.testWallet.changeAccount('0x1111111111111111111111111111111111111111'));await f.page.waitForFunction(()=>document.querySelector('[aria-label="Legacy iAERO to migrate"]')?.value===''&&document.querySelector('[aria-label="Legacy AutoVault shares to migrate"]')?.value==='');assert.equal(f.writes.length,0);
});
await run('overview-and-portfolio-new-pool-balances',async f=>{
 await f.go('Portfolio');await f.page.getByRole('region',{name:'Your portfolio summary',exact:true}).locator('.portfolio-principal h2').filter({hasText:'153.00'}).waitFor();const cash=f.page.getByRole('article',{name:'New staking USDC',exact:true});await cash.getByText('Earned xiAERO USDC:',{exact:true}).waitFor();await cash.getByText('Reserved exit USDC:',{exact:true}).waitFor();await cash.getByText('USDC inside aXiAERO:',{exact:true}).waitFor();
 await f.go('Overview');await f.page.getByRole('article',{name:'Your iAERO principal',exact:true}).getByText('153.00',{exact:true}).waitFor();await f.page.getByRole('region',{name:'Overview positions',exact:true}).getByText('aXiAERO compounding',{exact:true}).waitFor();assert.equal(await f.page.getByText('Awaiting deployment',{exact:true}).count(),0);assert.equal(f.writes.length,0);
 for(const width of [390,320]){await f.page.setViewportSize({width,height:844});for(const name of ['Portfolio','Overview']){await f.go(name);await f.page.getByText('xiAERO staking',{exact:true}).first().waitFor();await f.page.getByText('153.00',{exact:true}).first().waitFor();assert.equal(await f.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,name+' connected overflow '+width);} }

});
await run('late-migration-remains-available',async f=>{
 f.state.blockTimestamp=BigInt(Date.parse('2026-11-13T00:02:00Z')/1000);
 await f.go('Earn');await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();const banner=f.page.getByRole('region',{name:'Staking migration deadline',exact:true});await banner.getByRole('heading',{name:'Migrate to earn future staking rewards.',exact:true}).waitFor();assert.equal(await banner.getByText(/before that claim/).count(),0);await banner.getByRole('button',{name:'Migrate your stake',exact:true}).click();await f.page.getByText('New staking and compounding are open and verified.',{exact:true}).waitFor();assert.equal(await f.page.getByRole('button',{name:'Review legacy withdrawal',exact:true}).isEnabled(),true);assert.equal(f.writes.length,0);
},f=>f.page.clock.install({time:new Date('2026-11-13T00:02:00Z')}));
await run('deadline-updates-while-page-remains-open',async f=>{
 const banner=f.page.getByRole('region',{name:'Staking migration deadline',exact:true});await banner.getByRole('heading',{name:'Migrate before 12 November · 00:01 UTC.',exact:true}).waitFor();await f.page.clock.fastForward(120000);await banner.getByRole('heading',{name:'Migrate to earn future staking rewards.',exact:true}).waitFor();assert.equal(f.writes.length,0);
},f=>f.page.clock.install({time:new Date('2026-11-12T00:00:00Z')}));
const status=checks.every(c=>c.status==='PASS')?'PASS':'FAIL';await writeFile(resolve(out,'RESULT.json'),JSON.stringify({status,scope:'Mocked wallet and RPC; no real chain transaction',checks},null,2)+'\n');console.log(JSON.stringify({status,checks:checks.length}));if(status!=='PASS')process.exitCode=1;
