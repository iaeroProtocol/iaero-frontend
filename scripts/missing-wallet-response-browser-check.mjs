import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {decodeFunctionData,encodeFunctionResult,parseAbi} from 'viem';
import {liveFixture} from './live-fixture.mjs';
const origin=process.env.PREVIEW_URL??'http://127.0.0.1:4347',out=process.env.RESPONSE_CHECK_OUTPUT??'artifacts/wallet-response/browser';
assert(['127.0.0.1','app.iaero.finance','saero-functionality-20261027.iaero-frontend.pages.dev'].includes(new URL(origin).hostname));
await mkdir(out,{recursive:true});const checks=[];
const abi=parseAbi(['function previewClaim(address,address,uint256) view returns(uint256)','function previewClaimsForEpoch(address,address[],uint256) view returns(uint256[])']);
for(const [width,batches] of [[1440,1],[1440,3],[390,1],[320,3]]){
 const f=await liveFixture({viewport:{width,height:width<500?844:1050}},origin),{page,state,writes,boot}=f;let release;
 if(batches===3){boot.rewardTokenAddresses=Array.from({length:26},(_,i)=>'0x'+(100000+i).toString(16).padStart(40,'0'));state.customCall=(_to,data)=>{try{const {functionName,args}=decodeFunctionData({abi,data});return encodeFunctionResult({abi,functionName,result:functionName==='previewClaim'?1n:args[1].map(()=>1n)});}catch{return undefined;}};}
 let walletResponded=false;state.holdWalletResponse=new Promise(r=>{release=()=>{walletResponded=true;r();};});
 try{
  await page.goto(origin);await f.connect();await f.openLegacy();await page.getByRole('button',{name:'Claim all',exact:true}).click();
  await page.waitForFunction(()=>[...document.querySelectorAll('.transaction-dialog button')].some(b=>b.textContent==='Confirm in wallet'&&!b.disabled));await page.getByRole('button',{name:'Confirm in wallet',exact:true}).click();
  await page.getByRole('heading',{name:'Transaction complete',exact:true}).waitFor({timeout:45000});
  assert.equal(walletResponded,false,'the wallet response must remain unavailable until after the UI completes');
  assert.equal(writes.length,batches);assert.deepEqual(writes.map(w=>w.name),Array(batches).fill('claimMany'));
  assert.equal((await page.evaluate(()=>window.testWallet.calls)).filter(r=>r.method==='eth_sendTransaction').length,batches);
  await page.getByRole('link',{name:'View on BaseScan',exact:true}).waitFor();
  assert.equal(await page.getByText('A wallet request needs review',{exact:true}).count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
  release();await page.waitForTimeout(100);assert.equal(writes.length,batches);
  checks.push({width,batches,pass:true,walletResponseStillPendingAtCompletion:true,submissions:writes.length});await page.screenshot({path:out+'/'+width+'-'+batches+'.png',fullPage:true});
 }catch(error){await page.screenshot({path:out+'/'+width+'-'+batches+'-failed.png',fullPage:true});throw error;}
 finally{release?.();await f.browser.close();}
}
await writeFile(out+'/RESULT.json',JSON.stringify({status:'PASS',checks,scope:'Compiled app; mocked mining and wallet provider. The provider promise is withheld after mining until after the UI finishes. No real wallet, signatures or chain writes.'},null,2)+'\n');console.log(JSON.stringify({status:'PASS',checks}));
