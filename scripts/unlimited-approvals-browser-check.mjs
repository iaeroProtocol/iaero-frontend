import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {maxUint256,parseEther} from 'viem';
import {liveFixture} from './live-fixture.mjs';
const origin=process.env.PREVIEW_URL??'http://127.0.0.1:4349',out=process.env.APPROVAL_CHECK_OUTPUT??'artifacts/unlimited-approvals/browser';
assert(['127.0.0.1','app.iaero.finance','saero-functionality-20261027.iaero-frontend.pages.dev'].includes(new URL(origin).hostname));
await mkdir(out,{recursive:true});const checks=[];
for(const width of [1440,390,320]){
 const f=await liveFixture({viewport:{width,height:width<500?844:1050}},origin),{page,writes,state,registry,unit}=f;
 try{
  await page.goto(origin);await f.connect();
  for(const amount of ['0.25','0.5']){
   await f.openLegacy();await page.getByRole('button',{name:'Customise tokens to sweep',exact:true}).click();
   await page.getByRole('checkbox',{name:'Select WETH 0x4200…0006',exact:true}).waitFor();await page.getByRole('button',{name:'Clear selection',exact:true}).click();await page.getByRole('checkbox',{name:'Select WETH 0x4200…0006',exact:true}).check();await page.getByRole('textbox',{name:'Amount of WETH 0x4200…0006',exact:true}).fill(amount);
   await page.getByRole('button',{name:/^Review 1 token/}).click();await page.getByRole('button',{name:'Confirm sweep in wallet',exact:true}).waitFor();await page.getByText('Unlimited allowances, when needed',{exact:true}).waitFor();
   await page.getByRole('button',{name:'Confirm sweep in wallet',exact:true}).click();await page.getByRole('heading',{name:'Your rewards, put to work.',exact:true}).waitFor();
   await page.getByRole('button',{name:'Back to your rewards',exact:true}).click();await f.close();
  }
  const approvals=writes.filter(w=>w.name==='approve'),swaps=writes.filter(w=>w.name==='executePlanFromCallerAdvanced');
  assert.equal(approvals.length,1);assert.equal(approvals[0].args[1],maxUint256);assert.equal(approvals[0].args[0].toLowerCase(),registry.sweep.swapper.toLowerCase());
  assert.deepEqual(swaps.map(w=>w.args[0][0].amountIn),[parseEther('0.25'),parseEther('0.5')]);assert(swaps.every(w=>w.args[0][0].useAll===false));
  assert.equal(state.balances.get(registry.legacy.WETH.toLowerCase()),unit*5n/4n);assert.deepEqual(f.errors,[]);assert.deepEqual(f.external,[]);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  checks.push({width,pass:true,approval:'unlimited',approvals:1,swaps:2,selectedAmounts:['0.25','0.5']});await page.screenshot({path:out+'/'+width+'.png',fullPage:true});
 }catch(error){await page.screenshot({path:out+'/'+width+'-failed.png',fullPage:true});throw error;}finally{await f.browser.close();}
}
await writeFile(out+'/RESULT.json',JSON.stringify({status:'PASS',checks,scope:'Compiled app with mocked wallet/RPC. Actual approval calldata is max uint256, a later larger sweep reuses it, and only selected amounts are sold. No real signatures or chain writes.'},null,2)+'\n');console.log(JSON.stringify({status:'PASS',checks}));
