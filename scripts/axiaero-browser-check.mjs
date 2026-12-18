// aXiAERO conversion, profit and yield display: mocked wallet, RPC and APIs.
// Serves the built dist/ itself (no API middleware, no credentials, no .env).
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {extname,resolve} from 'node:path';
import {annualisedApy} from '../src/protocol-data/yield-model.ts';
import {formatYieldPercent} from '../src/protocol-data/yield-display.ts';
import {xiaeroFixture} from './xiaero-fixture.mjs';
const config=JSON.parse(await readFile('config/axiaero-display.json','utf8'));
const out=resolve('artifacts/axiaero-browser');await mkdir(out,{recursive:true});
const dist=resolve('dist'),types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{
 const path=new URL(req.url??'/','http://127.0.0.1').pathname;
 if(path.startsWith('/api/')){res.writeHead(404,{'content-type':'application/json'}).end('{"error":"not served"}');return;}
 const file=resolve(dist,'.'+(path==='/'?'/index.html':path));
 try{if(!file.startsWith(dist))throw Error();res.writeHead(200,{'content-type':types[extname(file)]??'application/octet-stream'}).end(await readFile(file));}
 catch{res.writeHead(200,{'content-type':'text/html'}).end(await readFile(resolve(dist,'index.html')));}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+server.address().port;
const E=10n**18n,U=10n**6n,now=Math.floor(Date.now()/1000),headHash='0x'+'5a'.repeat(32),checks=[],history=[];
// Base timing since the core's creation: 2-second blocks, then 200 ms blocks.
// The model reproduces both configured anchors (core creation, first compound).
// Anchored at the staking core's creation block (read-only, 12 Nov 2026).
const CORE=53473982n,CORE_TS=1793737311,FIRST=BigInt(config.firstCompound.block),SWITCH=CORE+82145n,SWITCH_TS=CORE_TS+164290;
const timeOf=n=>n<=SWITCH?CORE_TS+Number(n-CORE)*2:SWITCH_TS+Math.floor(Number(n-SWITCH)/5),head=SWITCH+BigInt((now-SWITCH_TS)*5);
const hashOf=n=>n===FIRST?config.firstCompound.blockHash:n===head?headHash:'0x'+n.toString(16).padStart(64,'0');
// Historical share values are redirected to a sentinel address the fixture
// answers with older values: 1 aXiAERO = 1.999 xiAERO + 0.2 USDC at the first compound.
const PAST_SHARE='0x00000000000000000000000000000000000a1002';
const record=name=>checks.push({name,pass:true});
const f=await xiaeroFixture(url),{page,state,browser,errors,external,writes,go,connect,unit}=f,d=f.d,s=f.s;
try{
 // The reviewed vault/core addresses, so the display binds to this deployment.
 d.vault=config.vault.toLowerCase();d.core=config.core.toLowerCase();delete d.migration;
 state.blockTimestamp=BigInt(now);
 // The staking yield estimate's inputs (shared with Overview): 5,000 USDC of
 // protocol income over 7 days (80% to stakers), the fixture's verified xiAERO
 // total and its iAERO price (0.64 AERO price × 0.95 peg).
 const WEEK=604800,end=now-60;
 state.protocolAnnualised={windowStart:end-WEEK,windowEnd:end,windowSeconds:WEEK,provisional:false,qualification:'verified',unverifiedChainIds:[],earnedApy:annualisedApy(5000n*E,1000n*E,WEEK),receivedApy:0,earnedIncomeUsdcWad:(5000n*E).toString(),receivedIncomeUsdcWad:'0',capitalUsdcWad:(1000n*E).toString(),earnedUnavailableReason:null,receivedUnavailableReason:null,earnedPriceObservedAt:now};
 const staked=BigInt(f.boot.metrics.iaeroStaking.totalStaked),iaeroPrice=BigInt(f.boot.metrics.market.aeroPriceUsdcWad)*BigInt(f.boot.metrics.market.iaeroPegWad)/E;
 const expectedForecast=formatYieldPercent(annualisedApy(4000n*E,staked*iaeroPrice/E,WEEK));
 const base=state.customRead;
 state.customRead=(to,data)=>{
  const at=to.toLowerCase();
  if(at===PAST_SHARE){const shares=BigInt('0x'+data.slice(10,74));return '0x'+(shares*1999n/1000n).toString(16).padStart(64,'0')+(shares*200000n/unit).toString(16).padStart(64,'0');}
  return base(to,data);
 };
 // Realistic Base header numbers (the shared fixture always answers block 123).
 await page.route('**/api/base',async route=>{
  const body=route.request().postDataJSON(),past=c=>c?.method==='eth_call'&&/^0x[\da-f]+$/i.test(c.params?.[1]??'')&&BigInt(c.params[1])!==head;
  const redirect=c=>past(c)&&c.params[0].to.toLowerCase()===d.vault&&c.params[0].data.startsWith('0x4cdad506')?{...c,params:[{...c.params[0],to:PAST_SHARE},c.params[1]]}:c;
  if(Array.isArray(body)?body.some(past):past(body)){history.historical=(history.historical??0)+1;return route.fallback({postData:JSON.stringify(Array.isArray(body)?body.map(redirect):redirect(body))});}
  if(Array.isArray(body)||!['eth_getBlockByNumber','eth_blockNumber'].includes(body?.method))return route.fallback();
  if(body.method==='eth_blockNumber')return route.fulfill({json:{jsonrpc:'2.0',id:body.id,result:'0x'+head.toString(16)}});
  const tag=body.params?.[0],number=tag==='latest'||tag===undefined?head:BigInt(tag);
  return route.fulfill({json:{jsonrpc:'2.0',id:body.id,result:{number:'0x'+number.toString(16),hash:hashOf(number),parentHash:'0x'+'00'.repeat(32),timestamp:'0x'+timeOf(number).toString(16),transactions:[],baseFeePerGas:'0x1',gasLimit:'0x3938700',gasUsed:'0x0',miner:'0x0000000000000000000000000000000000000000',difficulty:'0x0',extraData:'0x',logsBloom:'0x'+'00'.repeat(256),nonce:'0x0000000000000000',receiptsRoot:'0x'+'00'.repeat(32),sha3Uncles:'0x'+'00'.repeat(32),size:'0x1',stateRoot:'0x'+'00'.repeat(32),totalDifficulty:'0x0',transactionsRoot:'0x'+'00'.repeat(32),uncles:[],mixHash:'0x'+'00'.repeat(32)}}});
 });
 // Share history for the test wallet: one wrap of 5 shares for 9.5 xiAERO + 0.5 USDC.
 // The fixture vault redeems 5 shares for 10 xiAERO + 1 USDC: +0.5 xiAERO and +0.5 USDC.
 await page.route(u=>u.pathname==='/api/axiaero/history',async route=>{
  const q=new URL(route.request().url()).searchParams;history.push(Object.fromEntries(q));
  assert.equal(q.get('account'),'0x1111111111111111111111111111111111111111');
  const events=q.get('from')===config.deployment.block?[{kind:'wrap',block:(BigInt(config.deployment.block)+100n).toString(),logIndex:3,transaction:'0x'+'77'.repeat(32),shares:(5n*E).toString(),receipts:(95n*E/10n).toString(),usdc:(U/2n).toString(),counterparty:'0x1111111111111111111111111111111111111111'}]:[];
  return route.fulfill({json:{version:1,chainId:8453,vault:d.vault,account:q.get('account'),fromBlock:q.get('from'),toBlock:q.get('to'),toBlockHash:headHash,toTimestamp:now,events}});
 });
 const card=page.locator('section.axi-insight');
 await page.goto(url);await page.getByRole('heading',{level:1,name:/Your stake/}).waitFor();
 await card.locator('[data-axi-conversion]').filter({hasText:'1 aXiAERO = 2.000000 xiAERO'}).waitFor();
 const visitor=await card.innerText();
 assert.match(visitor,/\+ 0\.2000 USDC per share/);assert.match(visitor,/≈ \$1\.4160 per aXiAERO at today’s iAERO price/);
 assert.match(visitor,/Connect your wallet/);
 await card.locator('[data-axi-yield]').filter({hasText:'+0.043%'}).waitFor();
 const growth=await card.innerText();
 assert.match(growth,/Measured · growth per share since 12 Nov, not annualized\s*\+0\.043%/);assert.doesNotMatch(growth,/Realized aXiAERO APY/);
 await card.locator('[data-axi-forward]').filter({hasText:expectedForecast}).waitFor();
 assert.match(growth,/Estimated APY · forecast \(same as Overview’s Estimated iAERO APY\)/);assert.match(growth,/aXiAERO compounds automatically/);assert.match(growth,/Rewards may still await claim, conversion and distribution; costs reduce the payout\./);assert.doesNotMatch(growth,/staking yield|swap costs/);
 // The measured figure (a value here) has the rate colour, like the forecast figure.
 {const style=await card.evaluate(c=>{const color=s=>getComputedStyle(c.querySelector(s)).color;return {forecast:color('[data-axi-forward]'),measured:color('[data-axi-yield]')};});assert.equal(style.measured,style.forecast,'measured figure uses the rate colour');}
 assert.ok((await card.innerText()).indexOf('Estimated APY · forecast')<(await card.innerText()).indexOf('Measured ·'),'forecast shown before the measured figure');
 assert.doesNotMatch(growth,/USDC was added to the xiAERO stream/);
 assert.equal(history.length,0);assert.ok(history.historical>0);
 const cardForecast=await card.locator('[data-axi-forward]').innerText();
 await go('Overview');const overviewForecast=await page.locator('.iaero-observed-yield strong').first().innerText();
 assert.equal(cardForecast,expectedForecast);assert.equal(overviewForecast,cardForecast,'aXiAERO forecast equals the Overview staking yield');
 history.forecast={card:cardForecast,overview:overviewForecast,expected:expectedForecast};
 await go('Stake & claim');await page.getByRole('heading',{level:1,name:/Your stake/}).waitFor();
 record('visitor sees the conversion price, USD value, the staking-yield forecast (same figure as Overview) and the measured first-week growth (not annualized), without any wallet history read');
 await page.screenshot({path:resolve(out,'earn-visitor-1440.png'),fullPage:true});
 await connect();
 // Connecting opens Portfolio; return to Stake & claim for the Earn checks.
 await go('Stake & claim');await page.getByRole('heading',{level:1,name:/Your stake/}).waitFor();
 await card.locator('[data-axi-profit]').filter({hasText:'+$0.80'}).waitFor();
 const owner=await card.innerText();
 assert.match(owner,/\+0\.5000 xiAERO/);assert.match(owner,/\+0\.5000 USDC/);assert.equal(await card.locator('[data-axi-realized]').count(),0);
 assert.equal(history[0].from,config.deployment.block);assert.equal(history[0].to,head.toString());assert.equal(history[0].after,undefined);
 assert.equal(history.length,1);
 await page.locator('.post-positions [data-axi-rate]').filter({hasText:'1 aXiAERO = 2.000000 xiAERO + 0.2000 USDC · ≈ $1.4160'}).waitFor();
 record('connected wallet sees unrealized profit in xiAERO, USDC and USD, read from the vault deployment block, and the rate next to its aXiAERO balance');
 for(const width of [1440,390,320]){
  await page.setViewportSize({width,height:900});await page.evaluate(()=>{document.activeElement?.blur();window.scrollTo(0,0);});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'page overflow at '+width);
  const box=await card.boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<=width+1,'card inside viewport at '+width);
  const columns=await card.locator('.axi-insight-grid').evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(' ').length);assert.equal(columns,width>900?3:1);
  await card.scrollIntoViewIfNeeded();await page.evaluate(()=>document.activeElement?.blur());await page.screenshot({path:resolve(out,'earn-connected-'+width+'.png'),fullPage:true});
 }
 record('Earn card fits 1440, 390 and 320 px without horizontal overflow; three columns on desktop, one on mobile');
 await card.getByText('How these figures are calculated').click();{const details=await card.innerText();assert.match(details,/The same figure and calculation as Overview’s Estimated iAERO APY/);assert.doesNotMatch(details,/rewardRate|totalNotified/);}
 await card.getByText('Cost basis and value').click();assert.match(await card.innerText(),/9\.5000 xiAERO \+ 0\.5000 USDC/);
 record('calculation details and the average cost basis are available on request');
 await page.setViewportSize({width:390,height:900});
 await go('Portfolio');await page.getByRole('heading',{level:1,name:'Your portfolio.'}).waitFor();
 await page.locator('section.axi-insight [data-axi-profit]').filter({hasText:'+$0.80'}).waitFor();
 await page.locator('.post-position-row [data-axi-rate]').filter({hasText:'1 aXiAERO = 2.000000 xiAERO'}).waitFor();
 for(const width of [390,320,1440]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'portfolio overflow at '+width);await page.screenshot({path:resolve(out,'portfolio-'+width+'.png'),fullPage:true});}
 record('Portfolio shows the same card and the rate on the aXiAERO row at 390, 320 and 1440 px');
 await page.route(u=>u.pathname==='/api/axiaero/history',route=>{history.push({failed:true});return route.fulfill({status:503,json:{error:'down'}});});
 s.axi=6n*unit;await page.getByRole('button',{name:'Manage Auto-compounding'}).click();await page.getByRole('heading',{level:1,name:/Your stake/}).waitFor();
 await card.getByText(/No partial figure is shown/).waitFor({timeout:60000});
 assert.match(await card.innerText(),/Unavailable[\s\S]*No partial figure is shown\./);
 // After the failed read the wallet backs off: later polls send no history request.
 const failedAt=history.length;await card.getByText(/Next attempt after/).waitFor({timeout:60000}).catch(()=>{});
 await page.waitForTimeout(31000);assert.equal(history.length,failedAt,'no history re-read inside the back-off');
 record('a balance the history cannot reproduce shows unavailable, never a partial number, and the wallet backs off');
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.equal(writes.length,0);record('no page errors, external requests or wallet transactions');
 await writeFile(resolve(out,'RESULT.json'),JSON.stringify({status:'PASS',mode:'built dist served locally; wallet, Base RPC and APIs mocked; no real chain transaction',checks,historyRequests:history,forecast:history.forecast,errors,external},null,2)+'\n');
 console.log(JSON.stringify({status:'PASS',checks:checks.length}));
}catch(e){await page.screenshot({path:resolve(out,'FAILURE.png'),fullPage:true}).catch(()=>{});await writeFile(resolve(out,'FAILURE.txt'),String(e?.stack??e)+'\n');throw e;}
finally{await browser.close();server.close();}
