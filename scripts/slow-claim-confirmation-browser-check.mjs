import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {decodeFunctionData,encodeFunctionResult,parseAbi} from 'viem';
import {liveFixture} from './live-fixture.mjs';
const origin=process.env.PREVIEW_URL??'http://127.0.0.1:4341';
assert(['127.0.0.1','app.iaero.finance','saero-functionality-20261027.iaero-frontend.pages.dev'].includes(new URL(origin).hostname));
const out=process.env.CLAIM_CHECK_OUTPUT??'/private/tmp/iaero-claim-confirmation-20261031-results/browser';await mkdir(out,{recursive:true});
const abi=parseAbi(['function previewClaim(address,address,uint256) view returns(uint256)','function previewClaimsForEpoch(address,address[],uint256) view returns(uint256[])']);
const checks=[];
for(const width of [1440,390,320]){
 const f=await liveFixture({viewport:{width,height:width<500?844:1050}},origin),{page,state,writes,boot}=f;
 boot.rewardTokenAddresses=Array.from({length:26},(_,i)=>'0x'+(100000+i).toString(16).padStart(40,'0'));
 state.customCall=(_to,data)=>{try{const {functionName,args}=decodeFunctionData({abi,data});return encodeFunctionResult({abi,functionName,result:functionName==='previewClaim'?1n:args[1].map(()=>1n)});}catch{return undefined;}};
 let release;state.holdReceiptRead=new Promise(r=>{release=r;});
 try{
  await page.goto(origin);await f.connect();await f.openLegacy();await page.getByRole('button',{name:'Claim all',exact:true}).click();
  const confirm=page.getByRole('button',{name:'Confirm in wallet',exact:true});await page.waitForFunction(()=>[...document.querySelectorAll('.transaction-dialog button')].some(b=>b.textContent==='Confirm in wallet'&&!b.disabled));
  await page.clock.install();await confirm.click();await page.getByRole('link',{name:'Track transaction',exact:true}).waitFor();assert.equal(writes.length,1);assert.equal(writes[0].args[0].length,50);
  await page.clock.fastForward(310000);assert.equal(writes.length,1);await page.getByRole('button',{name:'Transaction submitted. Waiting for Base confirmation…',exact:true}).waitFor();
  assert.equal(await page.getByText(/next batch starts after this transaction confirms/).count(),1);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  release();await page.clock.resume();await page.getByRole('heading',{name:'Transaction complete',exact:true}).waitFor({timeout:30000});
  assert.equal(writes.length,3);assert.deepEqual(writes.map(w=>w.name),['claimMany','claimMany','claimMany']);assert.equal(writes[1].args[0].length,50);assert(writes[2].args[0].length>0&&writes[2].args[0].length<=50);
  assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);await page.screenshot({path:out+'/'+width+'-complete.png',fullPage:true});checks.push({width,pass:true,batches:writes.map(w=>w.args[0].length),delayMs:310000});
 }catch(e){await page.screenshot({path:out+'/'+width+'-failed.png',fullPage:true});throw e;}finally{await f.browser.close();}
}
await writeFile(out+'/RESULT.json',JSON.stringify({status:'PASS',checks,scope:'Compiled app; controlled wallet and RPC; five-minute-ten-second receipt delay; no real signing or transactions.'},null,2)+'\n');console.log(JSON.stringify({status:'PASS',checks}));
