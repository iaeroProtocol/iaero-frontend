import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {decodeFunctionData} from 'viem';
import {xiaeroFixture} from './xiaero-fixture.mjs';

const origin=process.env.PREVIEW_URL??'http://127.0.0.1:4354';assert.equal(new URL(origin).hostname,'127.0.0.1');
const sourceCommit=(await fetch(origin+'/frontend-config.json').then(r=>r.json())).sourceCommit;
if(process.env.AUDIT_COMMIT)assert.equal(sourceCommit,process.env.AUDIT_COMMIT);
const out=resolve(process.env.AUDIT_OUTPUT??'artifacts/website-third-pass');await mkdir(out,{recursive:true});const checks=[];
async function run(name,test){
 if(process.env.CASE&&process.env.CASE!==name)return;
 const f=await xiaeroFixture(origin);f.page.setDefaultTimeout(8000);
 try{await f.page.goto(origin);await f.connect();await f.go('Earn');await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();await test(f);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);checks.push({name,status:'PASS'});console.log('PASS:',name);}
 catch(error){checks.push({name,status:'FAIL',error:error.message,writes:f.writes.map(w=>w.name)});await f.page.screenshot({path:resolve(out,name+'-failure.png'),fullPage:true});console.log('FAIL:',name,error.message.slice(0,600));}
 finally{f.release?.();await f.browser.close();}
}
const confirm=f=>f.page.getByRole('button',{name:'Confirm in wallet',exact:true}).click();
async function heldReview(f,compound){
 if(compound)await f.page.getByRole('tab',{name:'Auto-compound',exact:true}).click();
 await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');
 // Hold the review request, never the still-loading initial position read.
 await f.page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(button=>button.textContent==='Review stake'&&!button.disabled));
 let entered;const gate=new Promise(resolve=>{f.release=resolve;}),started=new Promise(resolve=>{entered=resolve;});let once=true;
 await f.page.route('**/api/base',async route=>{
  const rpc=route.request().postDataJSON();let fn;try{if(rpc.method==='eth_call')fn=decodeFunctionData({abi:f.abi,data:rpc.params[0].data}).functionName;}catch{}
  if(once&&(compound?fn==='previewWrap':fn==='balanceOf'&&rpc.params[0].to.toLowerCase()===f.d.iAERO.toLowerCase())){once=false;entered();await gate;}
  return route.fallback();
 });
 await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await started;
}
for(const change of ['amount','strategy','source'])await run('pending-review-follows-'+change,async f=>{
 await heldReview(f,change==='source');
 if(change==='amount')await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('7');
 if(change==='strategy')await f.page.getByRole('tab',{name:'Auto-compound',exact:true}).click();
 if(change==='source')await f.page.getByRole('combobox',{name:'Compounding deposit token',exact:true}).selectOption('xi');
 f.release();await f.page.waitForTimeout(700);assert.equal(await f.page.getByRole('dialog').count(),0,'A changed form must discard its older pending review');assert.equal(f.writes.length,0);
 await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await f.page.getByRole('heading',{name:'Review your staking action',exact:true}).waitFor();
 await f.page.getByRole('dialog').getByText(change==='amount'?'Stake iAERO · 7 iAERO':change==='source'?'Join auto-compounding · 5 xiAERO':'Join auto-compounding · 5 iAERO',{exact:true}).waitFor();
 if(change==='source'){await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();assert.equal(f.writes.filter(w=>w.name==='stake').length,0,'Existing xiAERO must never consume liquid iAERO');assert.equal(f.writes.at(-1).name,'wrap');assert.equal(f.state.balances.get(f.d.iAERO.toLowerCase()),100n*f.unit);}
});
await run('compounding-review-names-its-input-asset',async f=>{
 await f.page.getByRole('tab',{name:'Auto-compound',exact:true}).click();await f.page.getByRole('combobox',{name:'Compounding deposit token',exact:true}).selectOption('xi');await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await f.page.getByRole('dialog').getByText('Join auto-compounding · 5 xiAERO',{exact:true}).waitFor();assert.equal(f.writes.length,0);
});
for(const component of ['converter','policy','oracle'])await run('principal-exits-independent-of-'+component,async f=>{
 const original=f.state.customCode;f.state.customCode=address=>{if(address.toLowerCase()===f.d[component].toLowerCase())throw Error('Synthetic unavailable peripheral');return original(address);};
 await f.page.getByRole('button',{name:'Refresh staking',exact:true}).click();await f.page.getByRole('button',{name:'Withdraw xiAERO as iAERO',exact:true}).click();await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();await f.close();assert.equal(f.writes.at(-1).name,'withdraw');
 await f.page.getByRole('button',{name:'Redeem aXiAERO',exact:true}).click();await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();await f.close();assert.equal(f.writes.at(-1).name,'redeem');
 const before=f.writes.length;await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await f.page.waitForTimeout(700);assert.equal(await f.page.getByRole('dialog').count(),0,'Entry must still require the complete verified deployment');assert.equal(f.writes.length,before);
});
await run('unverified-vault-preserves-verified-direct-withdrawal',async f=>{
 const original=f.state.customCode;f.state.customCode=address=>address.toLowerCase()===f.d.vault.toLowerCase()?'0x6002':original(address);
 await f.page.getByRole('button',{name:'Refresh staking',exact:true}).click();await f.page.getByRole('button',{name:'Withdraw xiAERO as iAERO',exact:true}).click();await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();await f.close();assert.equal(f.writes.at(-1).name,'withdraw');assert.equal(await f.page.getByRole('button',{name:'Redeem aXiAERO',exact:true}).isDisabled(),true);assert.equal(f.writes.filter(w=>w.name==='redeem').length,0);
});
await run('unverified-core-never-allows-an-exit',async f=>{
 const original=f.state.customCode;f.state.customCode=address=>address.toLowerCase()===f.d.core.toLowerCase()?'0x6002':original(address);
 await f.page.getByRole('button',{name:'Refresh staking',exact:true}).click();await f.page.getByText(/Staking runtime does not match/).waitFor();assert.equal(await f.page.getByRole('button',{name:'Withdraw xiAERO as iAERO',exact:true}).isDisabled(),true);assert.equal(f.writes.length,0);
});
await run('unverified-cash-preserves-principal-without-mislabelled-credit',async f=>{
 const original=f.state.customCode;f.state.customCode=address=>{if(address.toLowerCase()===f.d.USDC.toLowerCase())throw Error('Synthetic unavailable cash token');return original(address);};
 await f.page.getByRole('button',{name:'Refresh staking',exact:true}).click();await f.page.getByText(/USDC verification is unavailable/).waitFor();assert.equal(await f.page.getByRole('button',{name:'Claim USDC',exact:true}).isDisabled(),true);
 await f.page.getByRole('button',{name:'Redeem aXiAERO',exact:true}).click();await f.page.getByRole('dialog').getByText(/token units [(]USDC units unavailable[)]/).waitFor();await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();await f.close();
 await f.page.getByRole('button',{name:'Withdraw xiAERO as iAERO',exact:true}).click();await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();assert.deepEqual(f.writes.map(w=>w.name),['redeem','withdraw']);
});
for(const [component,button] of [['core','Withdraw xiAERO as iAERO'],['vault','Redeem aXiAERO']])await run('confirmation-rechecks-required-'+component,async f=>{
 await f.page.getByRole('button',{name:button,exact:true}).click();await f.page.getByRole('heading',{name:'Review your staking action',exact:true}).waitFor();const original=f.state.customCode;f.state.customCode=address=>address.toLowerCase()===f.d[component].toLowerCase()?'0x6002':original(address);
 await confirm(f);await f.page.getByText(/Staking runtime does not match/).waitFor();assert.equal(f.writes.length,0,'A cached review must not authorize an unverified target');
});
const status=checks.every(c=>c.status==='PASS')?'PASS':'FAIL';await writeFile(resolve(out,'RESULT.json'),JSON.stringify({status,sourceCommit,scope:'Loopback browser, synthetic wallet and RPC; no production transactions',checks},null,2)+'\n');console.log(JSON.stringify({status,checks:checks.length}));if(status!=='PASS')process.exitCode=1;
