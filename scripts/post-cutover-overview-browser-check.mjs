import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {decodeFunctionData,parseAbi,toFunctionSelector} from 'viem';
import {xiaeroFixture} from './xiaero-fixture.mjs';
const url=process.env.PREVIEW_URL??'http://127.0.0.1:4381',f=await xiaeroFixture(url),{page,state,browser,errors,external,writes}=f;
state.blockTimestamp=BigInt(Math.floor(Date.now()/1000));page.setDefaultTimeout(20000);
const out=resolve(process.env.POST_CUTOVER_OUTPUT??'artifacts/post-cutover-overview');await mkdir(out,{recursive:true});
const checks=[],record=name=>{checks.push({name,pass:true});console.log('PASS',name);},shot=name=>page.screenshot({path:resolve(out,name+'.png'),fullPage:true,animations:'disabled'});
const nav=()=>page.getByRole('navigation',{name:page.viewportSize().width<=640?'Mobile navigation':'Main navigation',exact:true});
let legacyReads=0;
const rewardSelectors=new Set(['previewClaim(address,address,uint256)','previewClaimsForEpoch(address,address[],uint256)','previewUSDCMany(address,uint256[])'].map(toFunctionSelector));
const aggregate=parseAbi(['function aggregate3((address target,bool allowFailure,bytes callData)[]) payable returns((bool success,bytes returnData)[])']);
function count(data){if(typeof data!=='string')return;if(rewardSelectors.has(data.slice(0,10)))legacyReads++;else try{for(const c of decodeFunctionData({abi:aggregate,data}).args[0])count(c.callData);}catch{}}
page.on('request',r=>{if(new URL(r.url()).pathname==='/api/base'&&r.method()==='POST'){const p=r.postDataJSON();for(const rpc of Array.isArray(p)?p:[p])if(rpc.method==='eth_call')count(rpc.params?.[0]?.data);}});
try{
 await page.goto(url);await page.getByRole('heading',{level:1,name:/Your stake/}).waitFor();assert.equal(await nav().getByRole('link',{name:'Stake & claim',exact:true}).getAttribute('aria-current'),'page');assert.equal(await nav().getByRole('link').count(),5);record('bare URL lands on Stake & claim, with Overview as a secondary navigation item');
 await nav().getByRole('link',{name:'Overview',exact:true}).click();await page.getByRole('heading',{level:1,name:/Stay liquid/}).waitFor();assert(new URL(page.url()).hash==='#overview');await page.getByRole('article',{name:'Protocol yield and claim history',exact:true}).waitFor();await page.locator('.yield-metrics').waitFor();record('Overview restores protocol income, funded rates and market information');await shot('overview-desktop-disconnected');
 await page.getByRole('button',{name:'Connect wallet',exact:true}).click();await page.getByRole('button',{name:'Test Browser Wallet',exact:true}).click();
 await page.getByRole('article',{name:'Your current iAERO principal',exact:true}).getByText('130.00',{exact:true}).waitFor();await page.getByRole('article',{name:'Your current claimable USDC',exact:true}).getByText('3.00',{exact:true}).waitFor();
 assert.equal(legacyReads,0);record('current iAERO is 130, including aXiAERO underlying once; payable USDC is 3, excluding all legacy and protocol income');
 for(const name of ['Claim & compound','Claim & sweep to USDC','Review legacy rewards'])assert.equal(await page.getByRole('button',{name,exact:true}).count(),0);
 assert.equal(await page.locator('.reward-tools').count(),0);assert.equal(await page.locator('.dashboard-reward-routes').count(),0);assert.equal(await page.getByText('Previous iAERO staking',{exact:true}).count(),0);record('old conversion shortcuts, legacy position rows and duplicate reward-route controls are absent from Overview');
 await page.getByText('Protocol transparency',{exact:true}).click();assert.equal(await page.getByRole('link',{name:/Previous staking/}).count(),0);await page.getByText('Protocol transparency',{exact:true}).click();record('contract directory presents current staking connections');
 await page.getByRole('button',{name:'How it works',exact:true}).click();await page.getByRole('dialog').getByRole('heading',{name:'Choose xiAERO or aXiAERO',exact:true}).waitFor();assert.doesNotMatch(await page.getByRole('dialog').innerText(),/wstiAERO|receive stiAERO|demo wallet|await.*deployment/i);await f.close();record('help explains current staking without obsolete receipt, demo or wrapper flows');
 await shot('overview-desktop-connected');await page.getByRole('button',{name:'Switch to dark theme',exact:true}).click();await shot('overview-desktop-dark');await page.getByRole('button',{name:'Switch to light theme',exact:true}).click();record('Overview supports both light and dark themes');
 await page.getByRole('region',{name:'Your overview'}).getByRole('button',{name:'Manage LIQ',exact:true}).click();await page.getByRole('heading',{level:1,name:'More from your LIQ.',exact:true}).waitFor();assert.equal(await page.getByRole('dialog').count(),0);record('LIQ management opens the current full page rather than an extra legacy-style dialog');
 await nav().getByRole('link',{name:'Overview',exact:true}).click();await page.getByRole('button',{name:'Manage & claim',exact:true}).click();await page.getByRole('heading',{level:1,name:/Your stake/}).waitFor();record('Overview claim action returns to the single current staking workflow');
 for(const width of [390,320]){
  await page.setViewportSize({width,height:844});await nav().getByRole('link',{name:'Overview',exact:true}).click();await page.getByRole('heading',{level:1,name:/Stay liquid/}).waitFor();
  assert.equal(await nav().getByRole('link').count(),5);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'Overview overflow '+width);
  await page.getByRole('article',{name:'Your current claimable USDC',exact:true}).getByText('3.00',{exact:true}).waitFor();if(width===390)await shot('overview-mobile');
  await nav().getByRole('link',{name:'Stake & claim',exact:true}).click();await page.getByRole('heading',{level:1,name:/Your stake/}).waitFor();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'Stake overflow '+width);record('Overview and default staking fit '+width+'px with five accessible navigation links');
 }
 await page.setViewportSize({width:1440,height:1050});await page.goto(url+'/#overview');await page.getByRole('heading',{level:1,name:/Stay liquid/}).waitFor();await page.reload();await page.getByRole('heading',{level:1,name:/Stay liquid/}).waitFor();record('Overview direct link survives reload without changing the default landing route');
 await page.goto(url+'/#not-a-page');await page.getByRole('heading',{level:1,name:/Your stake/}).waitFor();record('unknown routes still fall back to Stake & claim');
 await page.getByRole('link',{name:'Visit Legacy',exact:true}).click();await page.getByRole('heading',{level:1,name:/Your old rewards/}).waitFor();assert.equal(await page.getByRole('region',{name:'Legacy tools'}).getByRole('button').count(),3);record('Legacy reward claims, principal withdrawals and old AutoVault remain available');
 assert.equal(writes.length,0);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);record('no wallet writes, browser exceptions or external browser requests');
 await writeFile(resolve(out,'RESULT.json'),JSON.stringify({status:'PASS',checks,errors,external,writes:writes.length},null,2)+'\n');console.log(JSON.stringify({status:'PASS',checks:checks.length,out}));
}catch(e){await shot('FAILURE');await writeFile(resolve(out,'FAILURE.json'),JSON.stringify({status:'FAIL',checks,error:String(e),stack:e.stack,errors,external},null,2)+'\n');throw e;}finally{await browser.close();}
