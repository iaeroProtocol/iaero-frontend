import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {liveFixture} from './live-fixture.mjs';

const origin=process.env.PREVIEW_URL??'http://127.0.0.1:4345';
assert(['127.0.0.1','app.iaero.finance','saero-functionality-20261027.iaero-frontend.pages.dev'].includes(new URL(origin).hostname));
const out=process.env.PENDING_CHECK_OUTPUT??'/private/tmp/iaero-claim-confirmation-20261031-results/pending-recovery';
await mkdir(out,{recursive:true});
const checks=[];
for(const width of [1440,390,320])for(const saved of ['no-hash','hash','replacement']){
 const f=await liveFixture({viewport:{width,height:width<500?844:1050}},origin),{page,state,writes,registry,user}=f;
 await page.addInitScript(({user,to,saved})=>{
  const record={version:1,attempt:'previous-page-request',chainId:8453,user,to,action:'claimMany',...(saved==='no-hash'?{}:{hash:'0x'+'ef'.repeat(32)}),...(saved==='replacement'?{replaced:true}:{})};
  localStorage.setItem('saero:pending:8453:'+user.toLowerCase(),JSON.stringify(record));
 },{user,to:registry.legacy.epochDistributor,saved});
 let release;
 try{
  await page.goto(origin);await f.connect();
  assert.equal(await page.getByText('A wallet request needs review',{exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Check receipt',exact:true}).count(),0);
  await f.openLegacy();await page.getByRole('button',{name:'Claim all',exact:true}).click();
  const confirm=page.getByRole('button',{name:'Confirm in wallet',exact:true});await page.waitForFunction(()=>[...document.querySelectorAll('.transaction-dialog button')].some(b=>b.textContent==='Confirm in wallet'&&!b.disabled));
  const held=new Promise(r=>{release=r;});state.customBroadcast=async()=>{await held;};
  await confirm.click();await page.waitForFunction(()=>window.testWallet.calls.some(r=>r.method==='eth_sendTransaction'));
  assert.equal(writes.length,0);
  assert.equal(await page.getByText('A wallet request needs review',{exact:true}).count(),0);
  assert.equal(await page.evaluate(user=>navigator.locks.request('iaero:workflow:8453:'+user.toLowerCase(),{ifAvailable:true},lock=>!!lock),user),false);
  assert.equal((await page.evaluate(()=>window.testWallet.calls)).filter(r=>r.method==='eth_sendTransaction').length,1);
  release();await page.getByRole('heading',{name:'Transaction complete',exact:true}).waitFor();
  assert.equal(writes.length,1);
  assert.equal(await page.evaluate(user=>localStorage.getItem('saero:pending:8453:'+user.toLowerCase()),user),null);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
  checks.push({width,saved,pass:true,writes:writes.length,activeWorkflowLock:true});
  await page.screenshot({path:out+'/'+width+'-'+saved+'.png',fullPage:true});
 }catch(error){await page.screenshot({path:out+'/'+width+'-'+saved+'-failed.png',fullPage:true});throw error;}
 finally{release?.();await f.browser.close();}
}
await writeFile(out+'/RESULT.json',JSON.stringify({status:'PASS',checks,scope:'Compiled app and mocked wallet/RPC; old saved requests do not disable claims, the removed banner stays absent, active workflows retain their browser lock; no real signatures or transactions.'},null,2)+'\n');
console.log(JSON.stringify({status:'PASS',checks}));
