import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {decodeFunctionData,encodeFunctionResult,maxUint256} from 'viem';
import {xiaeroFixture} from './xiaero-fixture.mjs';

const origin=process.env.PREVIEW_URL??'http://127.0.0.1:4356';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const sourceCommit=(await fetch(origin+'/frontend-config.json').then(r=>r.json())).sourceCommit;
if(process.env.AUDIT_COMMIT)assert.equal(sourceCommit,process.env.AUDIT_COMMIT);
const out=resolve(process.env.AUDIT_OUTPUT??'artifacts/website-fourth-pass');
await mkdir(out,{recursive:true});
const checks=[];
async function run(name,test){
 if(process.env.CASE&&process.env.CASE!==name)return;
 const f=await xiaeroFixture(origin);f.page.setDefaultTimeout(9000);
 f.paused={core:false,vault:false,missing:undefined};
 const original=f.state.customRead;
 f.state.customRead=(to,data)=>{
  let call;try{call=decodeFunctionData({abi:f.abi,data});}catch{}
  const component=to.toLowerCase()===f.d.core.toLowerCase()?'core':to.toLowerCase()===f.d.vault.toLowerCase()?'vault':undefined;
  if(component&&call?.functionName==='paused'){
   if(f.paused.missing===component)throw Error('Synthetic pause read unavailable');
   return encodeFunctionResult({abi:f.abi,functionName:'paused',result:f.paused[component]});
  }
  if(component&&((call?.functionName==='stake'&&f.paused.core)||(call?.functionName==='wrap'&&f.paused.vault)))throw Error('execution reverted: EnforcedPause');
  return original(to,data);
 };
 try{
  await f.page.goto(origin);await f.connect();await f.go('Earn');
  await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();
  await f.page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Review stake'&&!b.disabled));
  await test(f);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
  checks.push({name,status:'PASS'});console.log('PASS:',name);
 }catch(error){
  checks.push({name,status:'FAIL',error:error.message,writes:f.writes.map(w=>w.name)});
  await f.page.screenshot({path:resolve(out,name+'-failure.png'),fullPage:true});console.log('FAIL:',name,error.message.slice(0,350));
 }finally{f.release?.();await f.browser.close();}
}
const confirm=f=>f.page.getByRole('button',{name:'Confirm in wallet',exact:true}).click();
async function review(f,compound=false,existing=false){
 if(compound)await f.page.getByRole('tab',{name:'Auto-compound',exact:true}).click();
 if(existing)await f.page.getByRole('combobox',{name:'Compounding deposit token',exact:true}).selectOption('xi');
 await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');
 await f.page.getByRole('button',{name:'Review stake',exact:true}).click();
 await f.page.getByRole('heading',{name:'Review your staking action',exact:true}).waitFor();
}
const refusal=f=>f.page.getByText(/(Staking|Compounding entry) is (paused|unavailable)/).first().waitFor();
for(const [component,compound,existing] of [['core',false,false],['vault',true,false],['vault',true,true]]){
 await run(component+'-pause-before-'+(existing?'existing-xi-wrap':compound?'compound':'stake')+'-confirmation',async f=>{
  await review(f,compound,existing);f.paused[component]=true;await confirm(f);await refusal(f);
  assert.equal(f.writes.length,0,'A known paused entry must refuse before approval or moving principal');
 });
}
for(const component of ['core','vault'])await run(component+'-pause-read-unavailable-before-confirmation',async f=>{
 await review(f,component==='vault');f.paused.missing=component;await confirm(f);await refusal(f);
 assert.equal(f.writes.length,0,'Unknown entry availability must refuse before an approval');
});
for(const component of ['core','vault'])await run(component+'-pauses-during-iAERO-approval',async f=>{
 await review(f,component==='vault');const original=f.state.customBroadcast;
 f.state.customBroadcast=async tx=>{const hash=await original(tx);const call=decodeFunctionData({abi:f.abi,data:tx.data});if(call.functionName==='approve'&&tx.to.toLowerCase()===f.d.iAERO.toLowerCase())f.paused[component]=true;return hash;};
 await confirm(f);await refusal(f);
 assert.deepEqual(f.writes.map(w=>w.name),['approve'],'After a confirmed allowance, a paused entry must not stake principal');
 await f.page.getByRole('link',{name:'Approve unlimited allowance ↗',exact:true}).waitFor();
});
await run('vault-pauses-after-stake-preserves-xi-and-skips-wrap-approvals',async f=>{
 await review(f,true);const original=f.state.customBroadcast;
 f.state.customBroadcast=async tx=>{const hash=await original(tx);const call=decodeFunctionData({abi:f.abi,data:tx.data});if(call.functionName==='stake')f.paused.vault=true;return hash;};
 await confirm(f);await refusal(f);
 assert.deepEqual(f.writes.map(w=>w.name),['approve','stake'],'A known paused vault must not solicit more wrap approvals');
 assert.equal(await f.page.getByRole('combobox',{name:'Compounding deposit token',exact:true}).inputValue(),'xi');
 await f.page.getByRole('link',{name:'iAERO staked; xiAERO is in your wallet ↗',exact:true}).waitFor();
 f.paused.vault=false;await review(f,true,true);await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();
 assert.equal(f.writes.filter(w=>w.name==='stake').length,1);assert.equal(f.writes.filter(w=>w.name==='wrap').length,1);
});
await run('stake-confirmed-after-review-expiry-keeps-progress-and-wrap-source',async f=>{
 f.state.allowances.set(f.d.iAERO.toLowerCase()+':'+f.d.core.toLowerCase(),maxUint256);
 await review(f,true);
 const original=f.state.customBroadcast;let entered;const started=new Promise(r=>entered=r),gate=new Promise(r=>f.release=r);
 f.state.customBroadcast=async tx=>{const hash=await original(tx);if(decodeFunctionData({abi:f.abi,data:tx.data}).functionName==='stake'){f.state.holdReceiptRead=gate;entered();}return hash;};
 await confirm(f);await started;
 await f.page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+3600001;});
 f.state.holdReceiptRead=undefined;f.release();
 await f.page.getByText(/Wallet or review changed/).first().waitFor();
 assert.equal(await f.page.getByRole('combobox',{name:'Compounding deposit token',exact:true}).inputValue(),'xi','A confirmed stake must not leave the retry set to consume iAERO again');
 await f.page.getByRole('link',{name:'iAERO staked; xiAERO is in your wallet ↗',exact:true}).waitFor();
 assert.deepEqual(f.writes.map(w=>w.name),['stake'],'An expired review must not continue to the wrap');
 await review(f,true,true);await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();
 assert.equal(f.writes.filter(w=>w.name==='stake').length,1);assert.equal(f.writes.filter(w=>w.name==='wrap').length,1);
});
await run('paused-core-allows-wrapping-existing-xi',async f=>{
 f.paused.core=true;await review(f,true,true);await confirm(f);
 await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();
 assert.equal(f.writes.filter(w=>w.name==='stake').length,0);assert.equal(f.writes.at(-1).name,'wrap');
});
await run('both-entry-pauses-preserve-all-four-exits',async f=>{
 f.paused.core=true;f.paused.vault=true;
 for(const name of ['Claim USDC','Claim exit USDC','Redeem aXiAERO','Withdraw xiAERO as iAERO']){
  await f.page.getByRole('button',{name,exact:true}).click();await confirm(f);
  await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();await f.close();
 }
 assert.deepEqual(f.writes.map(w=>w.name),['getReward','claimUSDC','redeem','withdraw']);
});
const status=checks.every(c=>c.status==='PASS')?'PASS':'FAIL';
await writeFile(resolve(out,'RESULT.json'),JSON.stringify({status,sourceCommit,scope:'Compiled UI on loopback with synthetic wallet/RPC and a local browser clock advance; no production transactions',checks},null,2)+'\n');
console.log(JSON.stringify({status,checks:checks.length}));if(status!=='PASS')process.exitCode=1;
