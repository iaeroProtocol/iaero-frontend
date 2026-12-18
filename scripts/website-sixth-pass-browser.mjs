import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {decodeFunctionData,encodeFunctionData} from 'viem';
import {xiaeroFixture} from './xiaero-fixture.mjs';

const origin=process.env.PREVIEW_URL??'http://127.0.0.1:4360';assert.equal(new URL(origin).hostname,'127.0.0.1');
const sourceCommit=(await fetch(origin+'/frontend-config.json').then(r=>r.json())).sourceCommit;if(process.env.AUDIT_COMMIT)assert.equal(sourceCommit,process.env.AUDIT_COMMIT);
const out=resolve(process.env.AUDIT_OUTPUT??'artifacts/website-sixth-pass');await mkdir(out,{recursive:true});const checks=[];
const user='0x1111111111111111111111111111111111111111',key='saero:pending:8453:'+user;
const pending=f=>f.page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'null'),key);
async function run(name,test){
 if(process.env.CASE&&process.env.CASE!==name)return;
 const f=await xiaeroFixture(origin);f.page.setDefaultTimeout(7000);
 try{await f.page.goto(origin);await f.connect();await f.go('Earn');await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();await test(f);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);checks.push({name,status:'PASS'});console.log('PASS:',name);}
 catch(error){checks.push({name,status:'FAIL',error:error.message,writes:f.writes.map(w=>w.name)});await f.page.screenshot({path:resolve(out,name+'-failure.png'),fullPage:true});console.log('FAIL:',name,error.message.slice(0,350));}
 finally{f.release?.();await f.browser.close();}
}
const confirm=f=>f.page.getByRole('button',{name:'Confirm in wallet',exact:true}).click();
for(const [name,button,fn,kind,reverted] of [
 ['fast-claim-orphan','Claim USDC','getReward','changed',false],
 ['fast-reverted-claim-orphan','Claim USDC','getReward','changed',true],
 ['fast-withdraw-zero-block','Withdraw xiAERO as iAERO','withdraw','zero',false],
 ['fast-redeem-orphan','Redeem aXiAERO','redeem','changed',false],
 ['fast-approval-orphan','Review stake','approve','changed',false],
])await run(name,async f=>{
 const send=f.state.customBroadcast;f.state.customBroadcast=async tx=>{const hash=await send(tx),call=decodeFunctionData({abi:f.abi,data:tx.data});if(call.functionName===fn){f.state.receiptFault={hash,kind,once:false};if(reverted)f.state.receiptsByHash.get(hash).status='0x0';}return hash;};
 if(fn==='approve')await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');
 await f.page.getByRole('button',{name:button,exact:true}).click();await confirm(f);
 await f.page.getByRole('heading',{name:'Finish your previous wallet request',exact:true}).waitFor();
 assert.equal(await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).count(),0,'An unverified receipt must never be shown as confirmed');
 assert.equal(f.writes.length,1);assert.equal((await pending(f))?.hash,f.writes[0].hash);
 f.state.receiptFault=undefined;await f.page.getByRole('button',{name:'Check confirmation',exact:true}).click();await f.page.getByText('Previous request resolved. Review the remaining action with fresh balances.',{exact:true}).waitFor();
 assert.equal(await pending(f),null);assert.equal(f.writes.length,1,'Repair must never repeat a write');
 if(fn==='approve'){
  await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();assert.deepEqual(f.writes.map(w=>w.name),['approve','stake']);
 }
});
await run('transient-fast-receipt-repairs-before-completing-workflow',async f=>{
 const send=f.state.customBroadcast;f.state.customBroadcast=async tx=>{const hash=await send(tx);if(decodeFunctionData({abi:f.abi,data:tx.data}).functionName==='approve')f.state.receiptFault={hash,kind:'changed',once:true};return hash;};
 await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();assert.deepEqual(f.writes.map(w=>w.name),['approve','stake']);assert.equal(await pending(f),null);assert.equal(f.state.receiptFault.reads,1);
});
await run('explicit-recovery-requires-a-canonical-receipt',async f=>{
 const hash=await f.state.customBroadcast({from:user,to:f.d.core,data:encodeFunctionData({abi:f.abi,functionName:'getReward',args:[]})});f.state.receiptFault={hash,kind:'changed',once:false};
 await f.page.evaluate(({key,hash,to,user})=>{localStorage.setItem(key,JSON.stringify({version:1,attempt:'reloaded-claim',chainId:8453,user,to,action:'getReward',hash}));window.dispatchEvent(new Event('saero:pending-changed'));},{key,hash,to:f.d.core,user});
 await f.page.getByRole('button',{name:'Check confirmation',exact:true}).click();await f.page.getByText(/No exact final receipt is available/).waitFor();assert.equal((await pending(f))?.hash,hash);assert.equal(f.writes.length,1);
 f.state.receiptFault=undefined;await f.page.getByRole('button',{name:'Check confirmation',exact:true}).click();await f.page.getByText('Previous request resolved. Review the remaining action with fresh balances.',{exact:true}).waitFor();assert.equal(await pending(f),null);assert.equal(f.writes.length,1);
});
await run('sweep-selection-waits-for-the-entire-read-recovery',async f=>{
 await f.go('Portfolio');await f.page.getByRole('region',{name:'Reward tools',exact:true}).getByRole('button',{name:'Claim & compound',exact:true}).click();await f.page.getByRole('button',{name:'Use tokens already in my wallet',exact:true}).click();await f.page.getByRole('button',{name:'Clear selection',exact:true}).click();await f.page.getByRole('checkbox',{name:'Select WETH 0x4200…0006',exact:true}).check();await f.page.getByRole('button',{name:/^Review 1 token/}).click();
 f.state.incompleteReceiptName='approve';await f.page.getByRole('button',{name:'Confirm sweep in wallet',exact:true}).click();const retry=f.page.getByRole('button',{name:'Retry Base reads',exact:true});await retry.waitFor();const hashes=f.writes.map(w=>w.hash);
 f.state.holdReceiptRead=new Promise(resolve=>f.release=resolve);await retry.click();await f.page.getByRole('button',{name:'Refreshing Base reads…',exact:true}).waitFor();
 assert.equal(await f.page.getByRole('checkbox',{name:'Select AERO 0x3f5b…a4Ee',exact:true}).isDisabled(),true,'Token selection must wait until recovery and its final form reset finish');
 assert.equal(await f.page.getByRole('combobox',{name:'Slippage per swap stage',exact:true}).isDisabled(),true);
 f.release();f.state.holdReceiptRead=undefined;await retry.waitFor();f.state.incompleteReceiptName=undefined;await retry.click();
 await f.page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Select all'&&!b.disabled));assert.deepEqual(f.writes.map(w=>w.hash),hashes);
 const checkbox=f.page.getByRole('checkbox',{name:'Select AERO 0x3f5b…a4Ee',exact:true});assert.equal(await checkbox.isChecked(),false);await checkbox.check();await f.page.getByRole('textbox',{name:'Amount of AERO 0x3f5b…a4Ee',exact:true}).fill('5');assert.equal(await checkbox.isChecked(),true);
});
const status=checks.every(c=>c.status==='PASS')?'PASS':'FAIL';await writeFile(resolve(out,'RESULT.json'),JSON.stringify({status,sourceCommit,scope:'Compiled loopback UI and synthetic wallet/RPC; fast noncanonical and incomplete receipts, no production transactions',checks},null,2)+'\n');console.log(JSON.stringify({status,checks:checks.length}));if(status!=='PASS')process.exitCode=1;
