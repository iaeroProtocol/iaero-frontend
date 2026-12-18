import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {decodeFunctionData,encodeFunctionResult} from 'viem';
import {xiaeroFixture} from './xiaero-fixture.mjs';
const origin=process.env.PREVIEW_URL??'http://127.0.0.1:8891',out=process.env.COLD_WALLET_OUTPUT??'artifacts/cold-wallet',checks=[];
await mkdir(out,{recursive:true});
const gate=()=>{let release;return {promise:new Promise(r=>release=r),release:()=>release()};};
const usdc=p=>p.locator('.wallet-assets .wallet-asset').filter({has:p.getByText('USDC',{exact:true})});
const liquid=p=>p.locator('[data-position="wallet"] .position-balance');
for(const width of [1440,390])for(const scenario of ['held','failed-bootstrap','partial','account-roundtrip','network','disconnect','expires','full-takeover']){
 const f=await xiaeroFixture(origin,{viewport:{width,height:width<500?844:1050}}),{page,state}=f,boot=gate(),code=gate(),releases=[boot.release,code.release],key=width+'-'+scenario;
 let bootReleased=false;
 try{
  page.setDefaultTimeout(12000);state.blockTimestamp=BigInt(Math.floor(Date.now()/1000));
  state.holdBootstrap=boot.promise;state.holdCodeRead=code.promise;
  const originalRead=state.customRead;
  state.customRead=(to,data)=>{
   let c;try{c=decodeFunctionData({abi:f.abi,data});}catch{return originalRead(to,data);}
   if(c.functionName==='balanceOf'&&String(c.args[0]).toLowerCase()!==f.user.toLowerCase())return encodeFunctionResult({abi:f.abi,functionName:'balanceOf',result:0n});
   return originalRead(to,data);
  };
  if(scenario==='failed-bootstrap')state.bootstrapFailure=true;
  if(scenario==='partial'){const read=state.customRead;state.customRead=(to,data)=>{let c;try{c=decodeFunctionData({abi:f.abi,data});}catch{return read(to,data);}if(to.toLowerCase()===f.d.USDC.toLowerCase()&&c.functionName==='balanceOf')throw Error('USDC balance unavailable');return read(to,data);};}
  let heldRequest,entered,hold;
  if(['account-roundtrip','network','disconnect'].includes(scenario)){
   entered=gate();hold=gate();releases.push(hold.release);let first=true;
   await page.route('**/api/base',async route=>{
    const q=route.request().postDataJSON();
    const calls=Array.isArray(q)?q:[q],ownBalances=calls.every(c=>{try{const d=decodeFunctionData({abi:f.abi,data:c.params?.[0]?.data});return c.method==='eth_call'&&d.functionName==='balanceOf'&&String(d.args[0]).toLowerCase()===f.user.toLowerCase();}catch{return false;}});
    if(first&&ownBalances){
     first=false;heldRequest=route.request();
     const replies=calls.map(c=>({jsonrpc:'2.0',id:c.id,result:encodeFunctionResult({abi:f.abi,functionName:'balanceOf',result:state.balances.get(c.params[0].to.toLowerCase())??0n})}));
     entered.release();await hold.promise;
     return route.fulfill({json:Array.isArray(q)?replies:replies[0]});
    }
    return route.fallback();
   });
  }
  if(scenario==='expires')await page.clock.install();
  await page.goto(origin+'/#portfolio');
  await page.getByRole('button',{name:'Connect wallet',exact:true}).click();
  await page.getByRole('button',{name:'Test Browser Wallet',exact:true}).click();
  await page.getByRole('button',{name:'0x1111…1111',exact:true}).waitFor();
  if(entered)await entered.promise;
  if(scenario==='account-roundtrip'||scenario==='network'){
   if(scenario==='account-roundtrip'){
    await page.evaluate(other=>window.testWallet.changeAccount(other),f.other);
    await page.getByRole('button',{name:'0x2222…2222',exact:true}).waitFor();
    await usdc(page).getByText('0.00',{exact:true}).waitFor();
    state.balances.set(f.d.USDC.toLowerCase(),275000000n);
    await page.evaluate(user=>window.testWallet.changeAccount(user),f.user);
    await page.getByRole('button',{name:'0x1111…1111',exact:true}).waitFor();
   }else{
    state.balances.set(f.d.USDC.toLowerCase(),275000000n);
    await page.evaluate(()=>window.testWallet.changeChain('0xa4b1'));
    await page.getByText('Your wallet is on chain 42161.',{exact:false}).waitFor();
   }
   await usdc(page).getByText('275.00',{exact:true}).waitFor();
   const response=page.waitForResponse(r=>r.request()===heldRequest);hold.release();await(await response).finished();
   await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
   await usdc(page).getByText('275.00',{exact:true}).waitFor();assert.equal(await usdc(page).getByText('250.00',{exact:true}).count(),0);
  }else if(scenario==='disconnect'){
   await page.getByRole('button',{name:'0x1111…1111',exact:true}).click();
   await page.getByRole('button',{name:'Disconnect',exact:true}).click();
   await page.getByRole('button',{name:'Connect wallet',exact:true}).waitFor();
   const response=page.waitForResponse(r=>r.request()===heldRequest);hold.release();await(await response).finished();
   assert.equal(await page.getByRole('button',{name:'0x1111…1111',exact:true}).count(),0);
   assert.equal(await page.getByText('250.00',{exact:true}).count(),0);
  }else{
   if(scenario==='partial'){await liquid(page).getByText('100.00',{exact:true}).waitFor();assert.match(await usdc(page).innerText(),/—/);}
   else{await usdc(page).getByText('250.00',{exact:true}).waitFor();await liquid(page).getByText('100.00',{exact:true}).waitFor();}
   assert.equal(bootReleased,false);
   assert.match(await page.locator('[data-position="legacy"] .position-balance').innerText(),/—/);
   assert.match(await page.locator('[data-position="liqStake"] .position-balance').innerText(),/—/);
   assert.match(await page.locator('.portfolio-personal-rewards h2').innerText(),/—/);
   await page.getByRole('button',{name:'Previous rewards',exact:true}).click();
   await page.getByRole('heading',{name:'Your legacy position.',exact:true}).waitFor();
   await page.getByText('Waiting for verified Base contract data.',{exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'Confirm in wallet',exact:true}).count(),0);
   await f.close();
   await page.getByRole('button',{name:'0x1111…1111',exact:true}).click();
   const wallet=page.getByRole('dialog');
   if(scenario!=='partial')await wallet.getByText('250.00',{exact:true}).waitFor();
   assert.match(await wallet.innerText(),/Base ETH/);await f.close();
   if(scenario==='failed-bootstrap'){bootReleased=true;boot.release();await page.getByText('Base reads interrupted',{exact:true}).waitFor();await usdc(page).getByText('250.00',{exact:true}).waitFor();}
   if(scenario==='full-takeover'){
    state.balances.set(f.d.USDC.toLowerCase(),300000000n);bootReleased=true;boot.release();
    await usdc(page).getByText('300.00',{exact:true}).waitFor();
    await page.locator('[data-position="legacy"]').getByText('20.00',{exact:true}).waitFor();
   }
   if(scenario==='expires'){await page.clock.fastForward(120100);await page.waitForFunction(()=>[...document.querySelectorAll('.wallet-asset')].find(e=>e.querySelector('strong')?.textContent==='USDC')?.textContent?.includes('—'));assert.match(await liquid(page).innerText(),/—/);}
  }
  assert.equal(f.writes.length,0);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:out+'/'+key+'.png',fullPage:true});
  checks.push({width,scenario,pass:true});console.log(JSON.stringify(checks.at(-1)));
 }catch(error){await page.screenshot({path:out+'/'+key+'-FAILURE.png',fullPage:true});await writeFile(out+'/'+key+'-FAILURE.json',JSON.stringify({error:error.stack,errors:f.errors,checks,body:await page.locator('body').innerText()},null,2)+'\n');throw error;}
 finally{for(const release of releases)release();await f.browser.close();}
}
await writeFile(out+'/RESULT.json',JSON.stringify({status:'PASS',checks,scope:'Compiled UI with deterministic held bootstrap/Xi code, wallet/header events and mocked read RPCs. No real signatures or transactions.',productionTransactionsSubmitted:0},null,2)+'\n');
console.log(JSON.stringify({status:'PASS',cases:checks.length}));
