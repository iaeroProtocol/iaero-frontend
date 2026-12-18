import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {liveFixture} from './live-fixture.mjs';
const origin=process.env.PREVIEW_URL??'http://127.0.0.1:8891',out=process.env.PROTOCOL_SUBTOTAL_OUTPUT??'artifacts/protocol-subtotal',E=10n**18n,checks=[];
assert.equal(new URL(origin).hostname,'127.0.0.1');await mkdir(out,{recursive:true});
for(const width of [1440,390])for(const scenario of ['one-expired-price','all-expired']){
 const f=await liveFixture({viewport:{width,height:width<500?844:1050}},origin),{page,state,registry}=f,key=width+'-'+scenario;
 try{
  page.setDefaultTimeout(15000);await page.clock.install({time:new Date()});const now=Math.floor(Date.now()/1000);
  const token=(n)=>'0x'+n.toString(16).padStart(40,'0'),asset=(n,value,age)=>({chainId:8453,token:token(n),decimals:18,symbol:'TOKEN'+n,amount:E.toString(),valueUsdcWad:(BigInt(value)*E).toString(),price:{source:'market-reference',observedAt:now-age,reference:'base:'+token(n),carriedForward:false}});
  state.protocolAssets=scenario==='one-expired-price'?[{chainId:8453,token:registry.legacy.USDC,decimals:6,symbol:'USDC',amount:'42000000',valueUsdcWad:(42n*E).toString()},asset(500,10,0),asset(501,14,1740)]:[asset(501,14,1801)];
  state.protocolPendingValue=((scenario==='one-expired-price'?66n:14n)*E).toString();
  state.protocolAnnualised={windowStart:now-604800,windowEnd:now,windowSeconds:604800,provisional:false,qualification:'verified',unverifiedChainIds:[],earnedApy:(1.01**(31536000/604800)-1)*100,receivedApy:0,earnedIncomeUsdcWad:(10000n*E).toString(),receivedIncomeUsdcWad:'0',capitalUsdcWad:(1000000n*E).toString(),earnedPriceObservedAt:now,earnedUnavailableReason:null,receivedUnavailableReason:null};
  await page.goto(origin+'/#overview');const card=page.getByRole('article',{name:'Protocol yield and claim history',exact:true}),pending=card.locator('.yield-metrics>div>strong').first();
  if(scenario==='one-expired-price'){
   await pending.getByText('66.00',{exact:false}).waitFor();const gross=await card.locator('.yield-apy strong').allTextContents();
   await page.clock.fastForward(61000);await pending.getByText('52.00',{exact:false}).waitFor();
   assert.match(await card.innerText(),/Priced pending subtotal/);assert.deepEqual(await card.locator('.yield-apy strong').allTextContents(),gross);
   await card.getByRole('button',{name:'Refresh protocol yield',exact:true}).click();await pending.getByText('52.00',{exact:false}).waitFor();
  }else{
   await card.getByText('Priced pending subtotal',{exact:true}).waitFor();assert.match(await pending.innerText(),/—/);
  }
  assert.equal(f.writes.length,0);assert.deepEqual(f.errors,[]);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:out+'/'+key+'.png',fullPage:true});checks.push({width,scenario,status:'PASS'});console.log(JSON.stringify(checks.at(-1)));
 }catch(e){await page.screenshot({path:out+'/'+key+'-FAILURE.png',fullPage:true});await writeFile(out+'/'+key+'-FAILURE.json',JSON.stringify({error:e.stack,body:await page.locator('body').innerText(),errors:f.errors},null,2)+'\n');throw e;}
 finally{await f.browser.close();}
}
await writeFile(out+'/RESULT.json',JSON.stringify({status:'PASS',checks,productionTransactionsSubmitted:0,scope:'Compiled website with deterministic reward-price expiry; preserves fresh USDC and token subtotals without inventing unavailable values.'},null,2)+'\n');
