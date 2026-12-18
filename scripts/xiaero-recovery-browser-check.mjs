import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {decodeFunctionData} from 'viem';
import {xiaeroFixture} from './xiaero-fixture.mjs';

const origin=process.env.PREVIEW_URL??'http://127.0.0.1:4351';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const baseline=process.env.BASELINE==='1',selected=process.env.CASE;
const out=resolve(process.env.RECOVERY_OUTPUT??'artifacts/xiaero-recovery-browser');await mkdir(out,{recursive:true});
const cases=[],user='0x1111111111111111111111111111111111111111',other='0x2222222222222222222222222222222222222222';
const journalKey='saero:pending:8453:'+user;
const deferred=()=>{let release;const promise=new Promise(r=>{release=r;});return {promise,release};};
const pending=page=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'null'),journalKey);
const calls=page=>page.evaluate(()=>window.testWallet.calls.filter(r=>r.method==='eth_sendTransaction').map(r=>r.params[0]));
async function mount(f){
  await f.page.goto(origin+'/test/browser/xiaero-lifecycle.html');
  const connect=f.page.getByRole('button',{name:'Connect test wallet',exact:true});await connect.waitFor();
  await f.page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Connect test wallet')?.disabled);
  await connect.click();await f.page.getByLabel('Harness wallet').getByText(user+':8453',{exact:true}).waitFor();
  await f.page.getByRole('button',{name:'Review stake',exact:true}).waitFor();
  await f.page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Review stake')?.disabled||!!document.querySelector('[aria-label="Previous wallet request"]'));
}
async function reviewStake(f){await f.page.getByRole('textbox',{name:'Staking amount'}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await f.page.getByRole('dialog').getByText(/Stake iAERO/).waitFor();}
async function confirm(f){await f.page.getByRole('button',{name:'Confirm in wallet',exact:true}).click();}
async function freshWithdrawal(f){
  const withdraw=f.page.getByRole('button',{name:'Withdraw xiAERO as iAERO',exact:true});await withdraw.waitFor();
  await f.page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Withdraw xiAERO as iAERO')?.disabled);
  await withdraw.click();await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();
}
async function heldApproval(f){
  const gate=deferred();f.state.holdReceiptRead=gate.promise;
  await reviewStake(f);await confirm(f);
  await f.page.getByRole('dialog').getByRole('link',{name:'Track transaction ↗',exact:true}).waitFor();
  assert.deepEqual(f.writes.map(w=>w.name),['approve']);const record=await pending(f.page);assert.ok(record.hash);
  const release=()=>{f.state.holdReceiptRead=undefined;gate.release();};f.releaseHeld=release;
  return {record,release};
}
async function changeWallet(f,address){await f.page.evaluate(a=>window.testWallet.changeAccount(a),address);await f.page.getByLabel('Harness wallet').getByText(address+':8453',{exact:true}).waitFor();}
async function noOldContinuation(f,held){
  if(!baseline){await f.page.getByRole('region',{name:'Previous wallet request',exact:true}).getByRole('link',{name:'Track previous transaction ↗',exact:true}).waitFor();assert.equal(await f.page.getByRole('dialog').count(),0);}
  held.release();
  if(baseline){await f.page.waitForFunction(()=>window.testWallet.calls.filter(r=>r.method==='eth_sendTransaction').length===2);assert.deepEqual(f.writes.map(w=>w.name),['approve','stake']);return;}
  await f.page.waitForFunction(key=>!localStorage.getItem(key),journalKey);
  // All mock RPCs after the held approval are immediate. The baseline control
  // must expose its next write within this same observation window.
  await f.page.waitForTimeout(650);
  assert.deepEqual(f.writes.map(w=>w.name),['approve']);assert.equal((await calls(f.page)).length,1);
  assert.equal(await f.page.getByRole('dialog').count(),0);
  await reviewStake(f);await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();
  assert.deepEqual(f.writes.map(w=>w.name),['approve','stake']);
}
async function run(name,test){
  if(selected&&selected!==name)return;
  const f=await xiaeroFixture(origin);f.page.setDefaultTimeout(12000);let held;
  try{
    await mount(f);held=await test(f);
    assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
    for(const request of await calls(f.page))assert.equal(request.from.toLowerCase(),user,'no request may come from B');
    const row={name,status:baseline?'REPRODUCED_BASELINE_FAULT':'PASS',writes:f.writes.map(w=>w.name),walletRequests:(await calls(f.page)).length};cases.push(row);console.log(JSON.stringify(row));
    await f.page.screenshot({path:resolve(out,name+'.png'),fullPage:true});
  }catch(e){await f.page.screenshot({path:resolve(out,name+'-FAILURE.png'),fullPage:true});await writeFile(resolve(out,name+'-FAILURE.txt'),e.stack+'\n');throw e;}
  finally{f.releaseHeld?.();held?.release?.();await f.browser.close();}
}

await run('unknown-hash-reload',async f=>{
  f.s.interruptNext=true;await reviewStake(f);await confirm(f);
  await f.page.waitForFunction(key=>!!JSON.parse(localStorage.getItem(key)??'null')&&!document.querySelector('[role="dialog"]'),journalKey);
  const record=await pending(f.page);assert.equal(record.hash,undefined);assert.equal((await calls(f.page)).length,1);assert.equal(f.writes.length,0);
  await mount(f);assert.equal((await pending(f.page)).attempt,record.attempt);
  if(baseline){
    assert.equal(await f.page.getByRole('region',{name:'Previous wallet request',exact:true}).count(),0);
    await reviewStake(f);await confirm(f);await f.page.getByText(/previous transaction is unresolved/).waitFor();
    assert.equal((await calls(f.page)).length,0);assert.equal((await pending(f.page)).attempt,record.attempt);return;
  }
  const region=f.page.getByRole('region',{name:'Previous wallet request',exact:true});await region.waitFor();
  assert.equal(await region.getByRole('button',{name:'Check confirmation',exact:true}).count(),0);
  assert.equal(await region.getByRole('button',{name:'Resolve request and refresh',exact:true}).isDisabled(),true);
  assert.equal(await f.page.getByRole('button',{name:'Review stake',exact:true}).isDisabled(),true);
  await f.page.getByRole('button',{name:'Refresh staking',exact:true}).click();assert.equal((await pending(f.page)).attempt,record.attempt);assert.equal((await calls(f.page)).length,0);
  await region.getByRole('checkbox').check();await region.getByRole('button',{name:'Resolve request and refresh',exact:true}).click();
  await f.page.getByText('Previous request resolved. Review the remaining action with fresh balances.',{exact:true}).waitFor();assert.equal(await pending(f.page),null);assert.equal((await calls(f.page)).length,0);
  await freshWithdrawal(f);assert.deepEqual(f.writes.map(w=>w.name),['withdraw']);
});

if(!baseline){
  await run('stale-recovery-consent',async f=>{
    f.s.interruptNext=true;await reviewStake(f);await confirm(f);
    const region=f.page.getByRole('region',{name:'Previous wallet request',exact:true});await region.waitFor();const record=await pending(f.page);
    await region.getByRole('checkbox').check();await changeWallet(f,other);await changeWallet(f,user);await region.waitFor();
    assert.equal(await region.getByRole('checkbox').isChecked(),false);assert.equal(await region.getByRole('button',{name:'Resolve request and refresh',exact:true}).isDisabled(),true);
    assert.equal((await pending(f.page)).attempt,record.attempt);assert.equal(f.writes.length,0);assert.equal((await calls(f.page)).length,1);
    await region.getByRole('checkbox').check();await region.getByRole('button',{name:'Resolve request and refresh',exact:true}).click();await freshWithdrawal(f);assert.deepEqual(f.writes.map(w=>w.name),['withdraw']);
  });
  for(const status of ['success','reverted'])await run('known-hash-'+status,async f=>{
    const held=await heldApproval(f),receipt=f.state.receiptsByHash.get(held.record.hash);f.state.receiptsByHash.delete(held.record.hash);held.release();
    await mount(f);const region=f.page.getByRole('region',{name:'Previous wallet request',exact:true});await region.getByRole('link',{name:'Track previous transaction ↗',exact:true}).waitFor();
    await region.getByRole('button',{name:'Check confirmation',exact:true}).click();await f.page.getByText(/No exact final receipt/).waitFor();assert.equal((await pending(f.page)).hash,held.record.hash);assert.equal((await calls(f.page)).length,0);
    f.state.receiptsByHash.set(held.record.hash,{...receipt,status:status==='success'?'0x1':'0x0'});
    await region.getByRole('button',{name:'Check confirmation',exact:true}).click();await f.page.getByText('Previous request resolved. Review the remaining action with fresh balances.',{exact:true}).waitFor();
    assert.equal(await pending(f.page),null);assert.equal((await calls(f.page)).length,0);await freshWithdrawal(f);assert.deepEqual(f.writes.map(w=>w.name),['approve','withdraw']);return held;
  });
  await run('persisted-replacement',async f=>{
    const held=await heldApproval(f);
    // Model the persisted state produced by the actual sender's replacement
    // callback (also exercised by the unit composition), then reload the app.
    await f.page.evaluate(({key,record})=>localStorage.setItem(key,JSON.stringify({...record,replaced:true})),{key:journalKey,record:held.record});
    await mount(f);held.release();const region=f.page.getByRole('region',{name:'Previous wallet request',exact:true});await region.waitFor();
    assert.equal(await region.getByRole('button',{name:'Check confirmation',exact:true}).count(),0);assert.equal((await pending(f.page)).hash,held.record.hash);
    assert.equal(await region.getByRole('button',{name:'Resolve request and refresh',exact:true}).isDisabled(),true);
    await region.getByRole('checkbox').check();await region.getByRole('button',{name:'Resolve request and refresh',exact:true}).click();
    await f.page.getByText('Previous request resolved. Review the remaining action with fresh balances.',{exact:true}).waitFor();assert.equal((await calls(f.page)).length,0);await freshWithdrawal(f);return held;
  });
  await run('explicit-rejection',async f=>{
    await f.page.evaluate(()=>{window.testWallet.options.rejectNextWrite=true;});await reviewStake(f);await confirm(f);
    await f.page.getByText(/You declined the wallet request/).waitFor();assert.equal(await pending(f.page),null);assert.equal(await f.page.getByRole('region',{name:'Previous wallet request',exact:true}).count(),0);assert.equal(f.writes.length,0);
    await reviewStake(f);await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();assert.deepEqual(f.writes.map(w=>w.name),['approve','stake']);
  });
}

await run('wallet-aba',async f=>{const held=await heldApproval(f);await changeWallet(f,other);await changeWallet(f,user);await noOldContinuation(f,held);return held;});
if(!baseline){
  await run('batched-wallet-aba',async f=>{const held=await heldApproval(f);await f.page.evaluate(({a,b})=>{window.testWallet.changeAccount(b);window.testWallet.changeAccount(a);},{a:user,b:other});await noOldContinuation(f,held);return held;});
  await run('chain-roundtrip',async f=>{const held=await heldApproval(f);await f.page.evaluate(()=>window.testWallet.changeChain('0x1'));await f.page.getByLabel('Harness wallet').getByText(user+':1',{exact:true}).waitFor();await f.page.evaluate(()=>window.testWallet.changeChain('0x2105'));await f.page.getByLabel('Harness wallet').getByText(user+':8453',{exact:true}).waitFor();await noOldContinuation(f,held);return held;});
  await run('batched-chain-roundtrip',async f=>{const held=await heldApproval(f);await f.page.evaluate(()=>{window.testWallet.changeChain('0x1');window.testWallet.changeChain('0x2105');});await noOldContinuation(f,held);return held;});
  await run('deployment-replacement',async f=>{const held=await heldApproval(f);await f.page.getByRole('button',{name:'Replace deployment proof',exact:true}).evaluate(button=>button.click());await noOldContinuation(f,held);return held;});
  await run('unmount-remount',async f=>{const held=await heldApproval(f);await f.page.getByRole('button',{name:'Hide Earn',exact:true}).evaluate(button=>button.click());await f.page.getByRole('heading',{name:'Earn your way.',exact:true}).waitFor({state:'detached'});await f.page.getByRole('button',{name:'Show Earn',exact:true}).click();await noOldContinuation(f,held);return held;});
  await run('stale-preparation',async f=>{
    const gate=deferred(),entered=deferred();f.releaseHeld=gate.release;let once=true;
    await f.page.route('**/api/base',async route=>{
      const rpc=route.request().postDataJSON();let name;try{if(rpc.method==='eth_call')name=decodeFunctionData({abi:f.abi,data:rpc.params[0].data}).functionName;}catch{}
      if(once&&name==='previewWrap'){once=false;entered.release();await gate.promise;}return route.fallback();
    });
    await f.page.getByRole('tab',{name:'Auto-compound',exact:true}).click();await f.page.getByRole('textbox',{name:'Staking amount'}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await entered.promise;
    await changeWallet(f,other);await changeWallet(f,user);gate.release();await f.page.waitForTimeout(650);assert.equal(await f.page.getByRole('dialog').count(),0);assert.equal((await calls(f.page)).length,0);
    assert.equal(await f.page.getByRole('textbox',{name:'Staking amount'}).inputValue(),'');await f.page.getByRole('textbox',{name:'Staking amount'}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await f.page.getByRole('dialog').getByText(/Join auto-compounding/).waitFor();
  });
}
await writeFile(resolve(out,'RESULT.json'),JSON.stringify({status:baseline?'BASELINE_FAULTS_REPRODUCED':'PASS',mode:'Compiled actual Earn + LiveProvider + shared sender/journal; mocked wallet and RPC; no real transactions',cases},null,2)+'\n');
console.log(JSON.stringify({status:baseline?'BASELINE_FAULTS_REPRODUCED':'PASS',checks:cases.length,cases:cases.map(c=>c.name)}));
