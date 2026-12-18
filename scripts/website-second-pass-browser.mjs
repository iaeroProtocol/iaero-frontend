import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {decodeFunctionData,encodeFunctionData,toFunctionSelector} from 'viem';
import {xiaeroFixture} from './xiaero-fixture.mjs';

const origin=process.env.PREVIEW_URL??'http://127.0.0.1:4352';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const sourceCommit=(await fetch(origin+'/frontend-config.json',{signal:AbortSignal.timeout(10000)}).then(r=>r.json())).sourceCommit;
if(process.env.AUDIT_COMMIT)assert.equal(sourceCommit,process.env.AUDIT_COMMIT);
const out=resolve(process.env.AUDIT_OUTPUT??'artifacts/website-second-pass');await mkdir(out,{recursive:true});
const checks=[];
const confirmedHash='0x'+'cd'.repeat(32),oldHash='0x'+'aa'.repeat(32);
const header=(number,timestamp)=>({number,hash:number==='0x7b'?confirmedHash:oldHash,timestamp:'0x'+timestamp.toString(16),parentHash:oldHash,transactions:[],baseFeePerGas:'0x1',gasLimit:'0x3938700',gasUsed:'0x0',miner:'0x'+'00'.repeat(20),difficulty:'0x0',extraData:'0x',nonce:'0x0000000000000000',logsBloom:'0x'+'00'.repeat(256),sha3Uncles:oldHash,stateRoot:oldHash,transactionsRoot:oldHash,receiptsRoot:oldHash,size:'0x1',totalDifficulty:'0x0',uncles:[]});
async function run(name,test){
 if(process.env.CASE&&process.env.CASE!==name)return;
 const f=await xiaeroFixture(origin);f.page.setDefaultTimeout(9000);
 try{await f.page.goto(origin);await f.connect();await test(f);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);checks.push({name,status:'PASS'});console.log('PASS:',name);}
 catch(error){checks.push({name,status:'FAIL',error:error.message,browserErrors:f.errors,writes:f.writes.map(w=>w.name)});await f.page.screenshot({path:resolve(out,name+'-failure.png'),fullPage:true});console.log('FAIL:',name,error.message.slice(0,600));}
 finally{f.release?.();await f.browser.close();}
}
async function openEarn(f){await f.go('Earn');await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();}
const confirm=f=>f.page.getByRole('button',{name:'Confirm in wallet',exact:true}).click();

await run('compounding-keeps-confirmed-receipt-floor',async f=>{
 await openEarn(f);await f.page.getByRole('tab',{name:'Auto-compound',exact:true}).click();await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await f.page.getByRole('heading',{name:'Review your staking action',exact:true}).waitFor();
 let lag=false;const original=f.state.customBroadcast,pinned=[];
 f.state.customBroadcast=async tx=>{const hash=await original(tx);if(hash)lag=true;return hash;};
 await f.page.route('**/api/base',async route=>{
  const rpc=route.request().postDataJSON();if(Array.isArray(rpc)||!lag)return route.fallback();
  if(rpc.method==='eth_getBlockByNumber'&&['latest','0x7a'].includes(rpc.params[0]))return route.fulfill({json:{jsonrpc:'2.0',id:rpc.id,result:header('0x7a',f.state.blockTimestamp-1n)}});
  if(rpc.method==='eth_call'){
   let fn;try{fn=decodeFunctionData({abi:f.abi,data:rpc.params[0].data}).functionName;}catch{}
   if(['stake','wrap'].includes(fn)){
    pinned.push({fn,block:rpc.params[1]});
    if(rpc.params[1]!=='0x7b')return route.fulfill({json:{jsonrpc:'2.0',id:rpc.id,error:{code:3,message:'execution reverted: confirmed allowance is not visible at the older latest head',data:'0x'}}});
   }
  }
  return route.fallback();
 });
 await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();assert.equal(f.writes.filter(w=>w.name==='stake').length,1);assert.equal(f.writes.filter(w=>w.name==='wrap').length,1);assert(pinned.some(r=>r.fn==='stake')&&pinned.some(r=>r.fn==='wrap'));assert(pinned.every(r=>r.block==='0x7b'));
});

await run('confirmed-new-pool-actions-enter-wallet-history',async f=>{
 await openEarn(f);await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();const stake=f.writes.find(w=>w.name==='stake');await f.close();await f.go('Portfolio');await f.page.locator('.portfolio-activity a[href="https://basescan.org/tx/'+stake.hash+'"]').waitFor();
 await f.page.reload();await f.connect();await f.page.locator('.portfolio-activity a[href="https://basescan.org/tx/'+stake.hash+'"]').waitFor();
});

await run('legacy-confirmation-floor-reaches-new-earn',async f=>{
 await openEarn(f);let lag=false;const original=f.state.customBroadcast;
 const oldLiquid=f.state.balances.get(f.d.iAERO.toLowerCase());
 await f.page.route('**/api/base',async route=>{
  const rpc=route.request().postDataJSON();if(Array.isArray(rpc)||!lag)return route.fallback();
  if(rpc.method==='eth_getBlockByNumber'&&['latest','0x7a'].includes(rpc.params[0]))return route.fulfill({json:{jsonrpc:'2.0',id:rpc.id,result:header('0x7a',f.state.blockTimestamp-1n)}});
  if(rpc.method==='eth_call'&&rpc.params[0].to.toLowerCase()===f.d.iAERO.toLowerCase()&&rpc.params[1]!=='0x7b'){
   let fn;try{fn=decodeFunctionData({abi:f.abi,data:rpc.params[0].data}).functionName;}catch{}
   if(fn==='balanceOf')return route.fulfill({json:{jsonrpc:'2.0',id:rpc.id,result:'0x'+oldLiquid.toString(16).padStart(64,'0')}});
  }
  return route.fallback();
 });
 f.state.customBroadcast=async tx=>{if(tx.to.toLowerCase()===f.registry.legacy.epochDistributor.toLowerCase()&&tx.data.slice(0,10)===toFunctionSelector('unstake(uint256)'))lag=true;return original(tx);};
 const before=f.writes.length;await f.page.getByRole('region',{name:'Staking migration deadline',exact:true}).getByRole('button',{name:'Migrate your stake',exact:true}).click();await f.page.getByText('New staking and compounding are open and verified.',{exact:true}).waitFor();await f.page.getByRole('textbox',{name:'Legacy iAERO to migrate',exact:true}).fill('5');await f.page.getByRole('button',{name:'Review legacy withdrawal',exact:true}).click();await confirm(f);await f.page.getByRole('heading',{name:'Transaction complete',exact:true}).waitFor();assert.equal(f.writes.length,before+1);lag=true;
 await f.page.getByRole('button',{name:'Continue migration',exact:true}).click();await f.page.getByText('New staking and compounding are open and verified.',{exact:true}).waitFor();await f.page.getByRole('button',{name:'Continue to new staking',exact:true}).click();await f.page.getByRole('button',{name:'Use available balance',exact:true}).click();assert.equal(await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).inputValue(),'105','New Earn must honor the earlier legacy withdrawal receipt, even if latest is still older');
});

await run('recovered-receipt-establishes-confirmation-floor',async f=>{
 const user='0x1111111111111111111111111111111111111111';
 const hash=await f.state.customBroadcast({to:f.d.core,from:user,data:encodeFunctionData({abi:f.abi,functionName:'stake',args:[5n*f.unit]})});
 await f.page.route('**/api/base',async route=>{
  const rpc=route.request().postDataJSON();if(Array.isArray(rpc))return route.fallback();
  if(rpc.method==='eth_getBlockByNumber'&&['latest','0x7a'].includes(rpc.params[0]))return route.fulfill({json:{jsonrpc:'2.0',id:rpc.id,result:header('0x7a',f.state.blockTimestamp-1n)}});
  if(rpc.method==='eth_call'&&rpc.params[0].to.toLowerCase()===f.d.core.toLowerCase()&&rpc.params[1]!=='0x7b'){
   let fn;try{fn=decodeFunctionData({abi:f.abi,data:rpc.params[0].data}).functionName;}catch{}
   if(fn==='balanceOf')return route.fulfill({json:{jsonrpc:'2.0',id:rpc.id,result:'0x'+(20n*f.unit).toString(16).padStart(64,'0')}});
  }
  return route.fallback();
 });
 await f.page.evaluate(({user,hash,to})=>{localStorage.setItem('saero:pending:8453:'+user,JSON.stringify({version:1,attempt:'previous-page-stake',chainId:8453,user,to,action:'stake',hash}));window.dispatchEvent(new Event('saero:pending-changed'));},{user,hash,to:f.d.core});
 await openEarn(f);await f.page.getByRole('button',{name:'Check confirmation',exact:true}).click();await f.page.getByText('Previous request resolved. Review the remaining action with fresh balances.',{exact:true}).waitFor();await f.page.getByRole('tab',{name:'Auto-compound',exact:true}).click();await f.page.getByRole('combobox',{name:'Compounding deposit token',exact:true}).selectOption('xi');await f.page.getByRole('button',{name:'Use available balance',exact:true}).click();assert.equal(await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).inputValue(),'25','An explicitly recovered receipt must protect the next balance read after reload');assert.equal(f.writes.length,1,'Recovery sends no new transaction');
});

await run('missing-optional-market-metrics-does-not-crash',async f=>{
 await openEarn(f);const boot={...f.boot};delete boot.metrics;await f.page.route('**/api/contracts',route=>route.fulfill({json:boot}));await f.page.getByRole('button',{name:'Refresh live contract data',exact:true}).click();await f.page.waitForFunction(()=>document.querySelector('[aria-label="iAERO price"] strong')?.textContent.includes('—'));await f.page.getByRole('heading',{name:'Earn USDC with xiAERO',exact:true}).waitFor();assert.equal(f.writes.length,0);
});
await run('partial-compound-records-completed-stake-and-resumes-wrap-only',async f=>{
 await openEarn(f);const original=f.state.customBroadcast;let rejectWrap=true;
 f.state.customBroadcast=async tx=>{const hash=await original(tx);let call;try{call=decodeFunctionData({abi:f.abi,data:tx.data});}catch{}if(hash&&tx.to.toLowerCase()===f.d.USDC.toLowerCase()&&call?.functionName==='approve'&&call.args[1]>0n&&rejectWrap){rejectWrap=false;await f.page.evaluate(()=>{window.testWallet.options.rejectNextWrite=true;});}return hash;};
 await f.page.getByRole('tab',{name:'Auto-compound',exact:true}).click();await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await confirm(f);await f.page.getByText(/You declined the wallet request/).waitFor();assert.equal(f.writes.filter(w=>w.name==='stake').length,1);assert.equal(f.writes.filter(w=>w.name==='wrap').length,0);
 assert.equal(await f.page.getByRole('combobox',{name:'Compounding deposit token',exact:true}).inputValue(),'xi');
 const stake=f.writes.find(w=>w.name==='stake');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();await confirm(f);await f.page.getByRole('heading',{name:'Action confirmed',exact:true}).waitFor();assert.equal(f.writes.filter(w=>w.name==='stake').length,1,'Confirmed stake must not be repeated');assert.equal(f.writes.filter(w=>w.name==='wrap').length,1);
 await f.close();await f.go('Portfolio');await f.page.locator('.portfolio-activity a[href="https://basescan.org/tx/'+stake.hash+'"]').waitFor();
});
await run('late-confirmation-records-original-wallet-without-leaking-history',async f=>{
 await openEarn(f);await f.page.getByRole('textbox',{name:'Staking amount',exact:true}).fill('5');await f.page.getByRole('button',{name:'Review stake',exact:true}).click();
 f.state.holdReceiptRead=new Promise(resolve=>{f.release=resolve;});await confirm(f);await f.page.getByRole('dialog').getByRole('link',{name:'Track transaction ↗',exact:true}).waitFor();const approval=f.writes[0];await f.page.evaluate(()=>window.testWallet.changeAccount('0x2222222222222222222222222222222222222222'));f.release();f.state.holdReceiptRead=undefined;
 await f.page.waitForFunction(hash=>JSON.parse(localStorage.getItem('iaero.live.activity.8453.0x1111111111111111111111111111111111111111')??'[]').some(a=>a.hash===hash),approval.hash);
 await f.go('Portfolio');assert.equal(await f.page.locator('.portfolio-activity a[href="https://basescan.org/tx/'+approval.hash+'"]').count(),0);assert.equal(f.writes.length,1,'Old wallet workflow must stop after its confirmed approval');
});
const status=checks.every(c=>c.status==='PASS')?'PASS':'FAIL';await writeFile(resolve(out,'RESULT.json'),JSON.stringify({status,sourceCommit,scope:'Local browser, synthetic wallet and deliberately lagging RPC; no real transactions',checks},null,2)+'\n');console.log(JSON.stringify({status,checks:checks.length}));if(status!=='PASS')process.exitCode=1;
