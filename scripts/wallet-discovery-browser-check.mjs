import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {liveFixture} from './live-fixture.mjs';
const origin=process.env.PREVIEW_URL??'http://127.0.0.1:8891',out=process.env.WALLET_DISCOVERY_OUTPUT??'artifacts/wallet-discovery',config=await fetch(origin+'/frontend-config.json').then(r=>r.json()),checks=[];
if(process.env.WALLET_DISCOVERY_COMMIT)assert.equal(config.sourceCommit,process.env.WALLET_DISCOVERY_COMMIT);
await mkdir(out,{recursive:true});
for(const width of [1440,390])for(const scenario of ['early','late','fallback','connected-late']){
 const f=await liveFixture({viewport:{width,height:width<500?844:1050},reducedMotion:'reduce'},origin),{page}=f,key=width+'-'+scenario;
 try{
  await page.addInitScript(scenario=>{
   const calls=window.rabbyDiscoveryCalls=[],make=(source,flags={})=>({...flags,on(){},removeListener(){},async request({method}){
    calls.push({source,method});
    if(method==='eth_accounts'||method==='eth_requestAccounts')return ['0x1111111111111111111111111111111111111111'];
    if(method==='eth_chainId')return '0x2105';
    throw Error('Unexpected wallet request: '+method);
   }});
   const announced=make('announced'),legacy=make('legacy',{isRabby:true,isMetaMask:true}),metamask=make('metamask',{isMetaMask:true});
   window.ethereum={...legacy,providers:[null,legacy,metamask]};
   window.announceRabby=()=>window.dispatchEvent(new CustomEvent('eip6963:announceProvider',{detail:{info:{uuid:'277a9475-27cf-49ed-bcfe-7dd08889fbca',name:'Rabby Wallet',rdns:'io.rabby',icon:''},provider:announced}}));
   if(scenario==='early')window.addEventListener('eip6963:requestProvider',window.announceRabby);
  },scenario);
  await page.goto(origin);
  await page.getByRole('button',{name:'Connect wallet',exact:true}).click();
  await page.getByRole('button',{name:'MetaMask',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:/^Rabby(?: Wallet)?$/}).count(),1);
  assert.equal(await page.getByRole('button',{name:'Test Browser Wallet',exact:true}).count(),1);
  assert.deepEqual(await page.evaluate(()=>window.rabbyDiscoveryCalls),[]);
  if(scenario==='late'){
   await page.getByRole('button',{name:'Rabby',exact:true}).waitFor();
   await page.evaluate(()=>window.announceRabby());
   await page.getByRole('button',{name:'Rabby Wallet',exact:true}).waitFor();
  }
  await page.screenshot({path:out+'/'+key+'-picker.png',fullPage:true});
  await page.getByRole('button',{name:scenario==='fallback'||scenario==='connected-late'?'Rabby':'Rabby Wallet',exact:true}).click();
  await page.getByRole('button',{name:'0x1111…1111',exact:true}).waitFor();
  if(scenario==='connected-late'){
   await page.evaluate(()=>window.announceRabby());
   await page.getByRole('button',{name:'0x1111…1111',exact:true}).click();
   await page.getByRole('heading',{name:'Your connected wallet.',exact:true}).waitFor();
   assert.equal((await page.evaluate(()=>window.rabbyDiscoveryCalls)).filter(c=>c.source==='announced').length,0);
   await page.getByRole('button',{name:'Disconnect',exact:true}).click();
   await page.getByRole('button',{name:'Connect wallet',exact:true}).click();
   await page.getByRole('button',{name:'Rabby Wallet',exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:/^Rabby(?: Wallet)?$/}).count(),1);
   await page.getByRole('button',{name:'Rabby Wallet',exact:true}).click();
   await page.getByRole('button',{name:'0x1111…1111',exact:true}).waitFor();
  }
  const calls=await page.evaluate(()=>window.rabbyDiscoveryCalls),accountRequests=source=>calls.filter(c=>c.source===source&&c.method==='eth_requestAccounts').length;
  assert.equal(accountRequests('announced'),scenario==='fallback'?0:1);
  assert.equal(accountRequests('legacy'),scenario==='fallback'||scenario==='connected-late'?1:0);
  assert.equal(accountRequests('metamask'),0);
  assert.equal(calls.some(c=>/send|sign/i.test(c.method)),false);
  assert.equal(f.writes.length,0);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  checks.push({width,scenario,pass:true,calls});
 }catch(error){await page.screenshot({path:out+'/'+key+'-FAILURE.png',fullPage:true});await writeFile(out+'/'+key+'-FAILURE.json',JSON.stringify({error:error.stack,checks,errors:f.errors},null,2)+'\n');throw error;}finally{await f.browser.close();}
}
await writeFile(out+'/RESULT.json',JSON.stringify({status:'PASS',sourceCommit:config.sourceCommit,checks,scope:'Compiled UI with mocked EIP-1193 providers and API reads; no real wallet pairing, signatures or transactions.'},null,2)+'\n');
console.log(JSON.stringify({status:'PASS',cases:checks.length,sourceCommit:config.sourceCommit}));
