import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {decodeFunctionData,encodeFunctionResult,parseAbi} from 'viem';
import {xiaeroFixture} from './xiaero-fixture.mjs';
const origin=process.env.PREVIEW_URL??'http://127.0.0.1:8891',out=process.env.PRINCIPAL_YIELD_OUTPUT??'artifacts/principal-yield';
assert.equal(new URL(origin).hostname,'127.0.0.1');await mkdir(out,{recursive:true});
const checks=[],gate=()=>{let release;return{promise:new Promise(r=>release=r),release:()=>release()};};
for(const width of [1440,390])for(const scenario of ['principal-before-rewards','liq-slow-initial','liq-auto-retry','pending-unknown','pending-success','pending-reverted']){
 const f=await xiaeroFixture(origin,{viewport:{width,height:width<500?844:1050}}),{page,state,d}=f,releases=[],key=width+'-'+scenario;
 try{
  page.setDefaultTimeout(20000);state.blockTimestamp=BigInt(Math.floor(Date.now()/1000));
  const extra=parseAbi(['function receiptToken() view returns(address)','function epochDist() view returns(address)','function iAERO() view returns(address)']);
  state.extraABI.push(...extra);const original=state.customRead,abi=[...f.abi,...extra];
  state.customRead=(to,data)=>{
   let q;try{q=decodeFunctionData({abi,data});}catch{return original(to,data);}
   const at=to.toLowerCase(),l=f.registry.legacy;
   if([l.epochDistributor,l.autoVault].some(a=>a.toLowerCase()===at)){
    const links={iAERO:l.iAERO,USDC:l.USDC,receiptToken:l.stiAERO,epochDist:l.epochDistributor};
    if(q.functionName in links)return encodeFunctionResult({abi,functionName:q.functionName,result:links[q.functionName]});
   }
   return original(to,data);
  };
  let attempts=0,refreshClicks=0;
  await page.addInitScript(()=>{window.liqRefreshClicks=0;document.addEventListener('click',e=>{if(e.target.closest?.('[aria-label="Refresh LIQ yield"]'))window.liqRefreshClicks++;});});
  if(scenario==='principal-before-rewards'){
   const boot=gate(),reward=gate();releases.push(boot.release,reward.release);state.holdBootstrap=boot.promise;
   await page.route('**/api/base',async route=>{
    const payload=route.request().postDataJSON();
    const held=(Array.isArray(payload)?payload:[payload]).some(q=>{try{return q.method==='eth_call'&&q.params[0].to.toLowerCase()===d.core.toLowerCase()&&decodeFunctionData({abi,data:q.params[0].data}).functionName==='earned';}catch{return false;}});
    if(held)await reward.promise;return route.fallback();
   });
   await page.goto(origin+'/#overview');await f.connect();await f.go('Overview');
   const principal=page.getByRole('article',{name:'Your iAERO principal',exact:true});
   await page.waitForFunction(()=>document.querySelector('[aria-label="Your iAERO principal"] .balance-amount')?.getAttribute('data-exact-amount')==='153');
   assert.match(await principal.innerText(),/Your iAERO principal/);
   assert.equal(await page.getByRole('button',{name:'Confirm in wallet',exact:true}).count(),0);
   assert.equal(state.bootstrapReads??0,0);
  }else if(scenario.startsWith('liq-')){
   await page.route('**/api/liq-yield',async route=>{
    attempts++;if(scenario==='liq-auto-retry'&&attempts===1)return route.fulfill({status:503,json:{error:'Synthetic first-load outage'}});
    if(scenario==='liq-slow-initial')await new Promise(r=>setTimeout(r,13000));
    return route.fallback();
   });
   const end=Math.floor(Date.now()/1000),E=10n**18n;
   state.protocolAnnualised={windowStart:end-604800,windowEnd:end,windowSeconds:604800,provisional:false,qualification:'verified',unverifiedChainIds:[],earnedApy:(1.01**(31536000/604800)-1)*100,receivedApy:0,earnedIncomeUsdcWad:(10000n*E).toString(),receivedIncomeUsdcWad:'0',capitalUsdcWad:(1000000n*E).toString(),earnedPriceObservedAt:end,earnedUnavailableReason:null,receivedUnavailableReason:null};
   await page.goto(origin+'/#overview');
   await page.getByRole('article',{name:'LIQ staking yield',exact:true}).getByText('12.48%',{exact:true}).waitFor();
   await page.waitForFunction(()=>document.querySelector('.iaero-observed-yield>strong')?.textContent?.includes('%'));
   assert.equal(await page.evaluate(()=>window.liqRefreshClicks),0);
   assert.equal(attempts,scenario==='liq-auto-retry'?2:1);
  }else{
   const hash=f.hash(99),record={version:1,attempt:'synthetic-'+scenario,chainId:8453,user:f.user,to:d.core,action:'stake',...(scenario==='pending-unknown'?{}:{hash})},journal='saero:pending:8453:'+f.user;
   if(record.hash)state.receiptsByHash.set(hash,{transactionHash:hash,transactionIndex:'0x0',blockHash:'0x'+'cd'.repeat(32),blockNumber:'0x7b',from:f.user,to:d.core,cumulativeGasUsed:'0x186a0',gasUsed:'0x186a0',effectiveGasPrice:'0x1',logs:[],logsBloom:'0x'+'00'.repeat(256),status:scenario==='pending-success'?'0x1':'0x0',type:'0x2'});
   await page.addInitScript(({journal,record})=>localStorage.setItem(journal,JSON.stringify(record)),{journal,record});
   await page.goto(origin+'/#earn');await f.connect();await f.go('Earn');
   const max=page.getByRole('button',{name:'Use available balance',exact:true}),review=page.getByRole('button',{name:'Review stake',exact:true});
   await page.waitForFunction(()=>![...document.querySelectorAll('button')].find(b=>b.textContent==='Use available balance')?.disabled);
   await max.click();assert.equal(await page.getByRole('textbox',{name:'Staking amount'}).inputValue(),'100');
   if(scenario==='pending-unknown'){
    const region=page.getByRole('region',{name:'Previous wallet request',exact:true});await region.waitFor();
    assert.equal(await region.getByRole('checkbox').count(),0);
    const regionY=await region.evaluate(e=>e.getBoundingClientRect().top),formY=await page.getByRole('textbox',{name:'Staking amount'}).evaluate(e=>e.getBoundingClientRect().top);assert(regionY<formY);
    await review.click();const dialog=page.getByRole('dialog');await dialog.getByText(/^Stake iAERO ·/).waitFor();
    assert.equal(await dialog.getByRole('button',{name:'Confirm in wallet',exact:true}).isDisabled(),true);
    assert(await page.evaluate(j=>!!localStorage.getItem(j),journal));
    await f.close();await region.getByRole('button',{name:'Request finished or cancelled',exact:true}).click();
    await page.waitForFunction(j=>!localStorage.getItem(j),journal);
   }else{
    await page.waitForFunction(j=>!localStorage.getItem(j),journal);
    assert.equal(await page.getByRole('region',{name:'Previous wallet request',exact:true}).count(),0);
    await review.click();await page.getByRole('dialog').getByText(/^Stake iAERO ·/).waitFor();
    assert.equal(await page.getByRole('dialog').getByRole('button',{name:'Confirm in wallet',exact:true}).isEnabled(),true);
   }
  }
  assert.equal(f.writes.length,0);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:out+'/'+key+'.png',fullPage:true});
  checks.push({width,scenario,status:'PASS',attempts,productionTransactionsSubmitted:0});console.log(JSON.stringify(checks.at(-1)));
 }catch(e){await page.screenshot({path:out+'/'+key+'-FAILURE.png',fullPage:true});await writeFile(out+'/'+key+'-FAILURE.json',JSON.stringify({error:e.stack,checks,errors:f.errors,body:await page.locator('body').innerText()},null,2)+'\n');throw e;}
 finally{for(const release of releases)release();await f.browser.close();}
}
await writeFile(out+'/RESULT.json',JSON.stringify({status:'PASS',checks,scope:'Compiled website, synthetic wallet/RPC fixtures. No signatures or transactions; no manual LIQ refresh in automatic loading cases.'},null,2)+'\n');
