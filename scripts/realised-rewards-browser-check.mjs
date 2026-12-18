import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {liveFixture} from './live-fixture.mjs';
const origin=process.env.PREVIEW_URL??'http://127.0.0.1:8871';assert.equal(new URL(origin).hostname,'127.0.0.1');
const source=JSON.parse(await readFile('artifacts/realised-rewards/READ_ONLY_REPORT.json','utf8'));
const checks=[];
for(const width of [320,390,768,1440]){
 const fixture=await liveFixture({viewport:{width,height:1050}}),{page,state,browser,writes,errors,external}=fixture;
 state.protocolRealised={...source,readAtMs:Date.now()};state.protocolReceivedSubtotal='7508135544588099574874';state.protocolReceivedPartial=true;
 try{
  await page.goto(origin+'/#overview');
  const card=page.getByRole('article',{name:'Protocol yield and claim history',exact:true});
  await card.getByText('USDC realised · last 7 days',{exact:true}).waitFor();
  assert.equal((await card.locator('.yield-metrics>div>strong').nth(1).innerText()).replace(/\s+/g,' '),'8,693.34 USDC');
  assert.equal(await card.getByText('USDC subtotal; other received tokens are unpriced.',{exact:true}).count(),0);
  await card.locator('.realised-reward-details>summary').click();
  await card.getByText('iAERO staking share',{exact:true}).waitFor();await card.getByText('LIQ staking share',{exact:true}).waitFor();
  assert((await card.innerText()).includes('7,683.78'));assert((await card.innerText()).includes('1,009.56'));
  assert((await card.innerText()).includes('previously accrued or recovered rewards'));
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);assert.equal(overflow,false);
  const targets=await card.locator('a[href^="https://basescan.org/tx/"]').evaluateAll(nodes=>nodes.map(node=>({target:node.target,rel:node.rel})));
  assert(targets.length>0);assert(targets.every(node=>node.target==='_blank'&&node.rel.includes('noreferrer')));
  await mkdir('artifacts/realised-rewards/browser',{recursive:true});
  await card.screenshot({path:`artifacts/realised-rewards/browser/card-${width}.png`});
  // A failed new report must not substitute the older partial claim subtotal.
  state.protocolRealised={...source,status:'unavailable',readAtMs:Date.now(),reason:'Finalized conversion receipts are temporarily unavailable.',totalUsdcWad:null,swapUsdcWad:null,directUsdcWad:null,
   beneficiaries:source.beneficiaries.map(row=>({...row,valueUsdcWad:null}))};
  await card.getByRole('button',{name:'Refresh protocol yield',exact:true}).click();
  await card.getByText('Finalized conversion receipts unavailable',{exact:true}).waitFor();
  assert.equal((await card.locator('.yield-metrics>div>strong').nth(1).innerText()).replace(/\s+/g,' '),'— USDC');
  assert.equal(writes.length,0);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  checks.push({width,display:'8,693.34 USDC',beneficiariesExact:true,noOverflow:true,missingReceiptsUnknown:true,signaturesOrWrites:0});
 }finally{await browser.close();}
}
const result={status:'PASS',scope:'Compiled frontend with captured finalized read-only accounting fixture; no wallet connection, signatures or transactions',checks};
await writeFile('artifacts/realised-rewards/BROWSER.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
