import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {decodeFunctionData,encodeFunctionResult} from 'viem';
import {xiaeroFixture} from './xiaero-fixture.mjs';

const origin=process.env.PREVIEW_URL??'http://127.0.0.1:4358';assert.equal(new URL(origin).hostname,'127.0.0.1');
const sourceCommit=(await fetch(origin+'/frontend-config.json').then(r=>r.json())).sourceCommit;
if(process.env.AUDIT_COMMIT)assert.equal(sourceCommit,process.env.AUDIT_COMMIT);
const out=resolve(process.env.AUDIT_OUTPUT??'artifacts/website-fifth-pass');await mkdir(out,{recursive:true});const checks=[];
async function run(name,test){
 if(process.env.CASE&&process.env.CASE!==name)return;
 const f=await xiaeroFixture(origin);f.page.setDefaultTimeout(8000);f.quote={cash:undefined,shares:undefined,cashDown:false,sharesDown:false};
 const read=f.state.customRead;
 f.state.customRead=(to,data)=>{
  let call;try{call=decodeFunctionData({abi:f.abi,data});}catch{}
  if(to.toLowerCase()===f.d.vault.toLowerCase()&&call){
   if(call.functionName==='previewWrapUSDC'){if(f.quote.cashDown)throw Error('Synthetic USDC quote unavailable');if(f.quote.cash!==undefined)return encodeFunctionResult({abi:f.abi,functionName:'previewWrapUSDC',result:f.quote.cash});}
   if(call.functionName==='previewWrap'){if(f.quote.sharesDown)throw Error('Synthetic share quote unavailable');if(f.quote.shares!==undefined)return encodeFunctionResult({abi:f.abi,functionName:'previewWrap',result:f.quote.shares});}
   if(call.functionName==='wrap'){
    const cash=f.quote.cash??call.args[0]*200000n/f.unit,shares=f.quote.shares??call.args[0]/2n;
    if(f.quote.cashDown||f.quote.sharesDown||cash>call.args[1]||shares<call.args[2]||cash>(f.state.balances.get(f.d.USDC.toLowerCase())??0n))throw Error('execution reverted: Slippage or insufficient USDC');
   }
  }
  return read(to,data);
 };
 try{
  await f.page.goto(origin);await f.connect();await f.go('Earn');await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();
  await f.page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Review stake'&&!b.disabled));
  await test(f);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);checks.push({name,status:'PASS'});console.log('PASS:',name);
 }catch(error){checks.push({name,status:'FAIL',error:error.message,writes:f.writes.map(w=>w.name)});await f.page.screenshot({path:resolve(out,name+'-failure.png'),fullPage:true});console.log('FAIL:',name,error.message.slice(0,350));}
 finally{await f.browser.close();}
}
const confirm=f=>f.page.getByRole('button',{name:'Confirm in wallet',exact:true}).click();
async function review(f,existing=false){
 await f.page.getByRole('tab',{name:'Auto-compound',exact:true}).click();if(existing)await f.page.getByRole('combobox',{name:'Compounding deposit token',exact:true}).selectOption('xi');
 await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await f.page.getByRole('heading',{name:'Review your staking action',exact:true}).waitFor();
}
for(const fault of ['cash ceiling','share minimum','USDC balance','cash quote unavailable','share quote unavailable'])await run('changed-'+fault.replaceAll(' ','-')+'-refuses-before-principal',async f=>{
 await review(f);
 if(fault==='cash ceiling')f.quote.cash=1020000n;
 if(fault==='share minimum')f.quote.shares=2n*f.unit;
 if(fault==='USDC balance')f.state.balances.set(f.d.USDC.toLowerCase(),1n);
 if(fault==='cash quote unavailable')f.quote.cashDown=true;
 if(fault==='share quote unavailable')f.quote.sharesDown=true;
 await confirm(f);await f.page.getByRole('dialog').waitFor({state:'detached'});
 assert.equal(f.writes.length,0,'A compounding deposit already outside its reviewed funding/share bounds must not approve or stake principal');
 assert.equal(f.state.balances.get(f.d.iAERO.toLowerCase()),100n*f.unit);
});
await run('contribution-changes-during-iAERO-approval',async f=>{
 await review(f);const send=f.state.customBroadcast;
 f.state.customBroadcast=async tx=>{const hash=await send(tx);if(decodeFunctionData({abi:f.abi,data:tx.data}).functionName==='approve'&&tx.to.toLowerCase()===f.d.iAERO.toLowerCase())f.quote.cash=1020000n;return hash;};
 await confirm(f);await f.page.getByText(/contribution changed/).first().waitFor();assert.deepEqual(f.writes.map(w=>w.name),['approve'],'A completed allowance must not carry on into a now-invalid deposit');
});
await run('share-quote-changes-after-stake-then-resumes-wrap-only',async f=>{
 await review(f);const send=f.state.customBroadcast;
 f.state.customBroadcast=async tx=>{const hash=await send(tx);if(decodeFunctionData({abi:f.abi,data:tx.data}).functionName==='stake')f.quote.shares=2n*f.unit;return hash;};
 await confirm(f);await f.page.getByText(/share quote changed/).first().waitFor();assert.deepEqual(f.writes.map(w=>w.name),['approve','stake']);
 assert.equal(await f.page.getByRole('combobox',{name:'Compounding deposit token',exact:true}).inputValue(),'xi');
 f.quote.shares=undefined;await review(f,true);await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();assert.equal(f.writes.filter(w=>w.name==='stake').length,1);assert.equal(f.writes.filter(w=>w.name==='wrap').length,1);
});
await run('spending-only-the-optional-cash-cushion-still-wraps',async f=>{
 await review(f);f.state.balances.set(f.d.USDC.toLowerCase(),1005000n);
 await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();
 assert.equal(f.writes.filter(w=>w.name==='stake').length,1);assert.equal(f.writes.at(-1).name,'wrap');assert.equal(f.writes.at(-1).args[1],1010000n,'The original cash maximum must remain in calldata');
});
await run('lower-cash-requirement-after-receipt-approval-is-usable',async f=>{
 await review(f,true);const send=f.state.customBroadcast;
 f.state.customBroadcast=async tx=>{const hash=await send(tx);if(decodeFunctionData({abi:f.abi,data:tx.data}).functionName==='approve'&&tx.to.toLowerCase()===f.d.core.toLowerCase()){f.quote.cash=0n;f.state.balances.set(f.d.USDC.toLowerCase(),0n);}return hash;};
 await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();assert.equal(f.writes.filter(w=>w.name==='stake').length,0);assert.equal(f.writes.at(-1).args[1],1010000n);
});
await run('direct-stake-does-not-depend-on-compounding-entry-quotes',async f=>{
 f.quote.cashDown=true;f.quote.sharesDown=true;await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();assert.deepEqual(f.writes.map(w=>w.name),['approve','stake']);
});
const status=checks.every(c=>c.status==='PASS')?'PASS':'FAIL';await writeFile(resolve(out,'RESULT.json'),JSON.stringify({status,sourceCommit,scope:'Compiled loopback UI, synthetic wallet/RPC and changing real-contract-shaped quotes; no production transactions',checks},null,2)+'\n');console.log(JSON.stringify({status,checks:checks.length}));if(status!=='PASS')process.exitCode=1;
