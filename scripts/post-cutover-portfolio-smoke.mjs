import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {xiaeroFixture} from './xiaero-fixture.mjs';
const url=process.env.PREVIEW_URL??'http://127.0.0.1:4381';
const f=await xiaeroFixture(url),{page,state,browser,errors,external}=f;
state.blockTimestamp=BigInt(Math.floor(Date.now()/1000));page.setDefaultTimeout(20000);
const out=resolve('artifacts/post-cutover-browser');await mkdir(out,{recursive:true});
try{
 await page.goto('http://127.0.0.1:4381/#portfolio');await page.getByRole('button',{name:'Connect wallet',exact:true}).first().click();await page.getByRole('button',{name:'Test Browser Wallet',exact:true}).click();
 const cash=page.getByRole('region',{name:'Current rewards'}).getByText('2.00',{exact:true});await cash.waitFor();
 await page.locator('.post-position-row').filter({hasText:'USDC rewards staking'}).getByText('20.00',{exact:true}).waitFor();
 await page.locator('.post-position-row').filter({hasText:'Auto-compounding'}).getByText('5.00',{exact:true}).waitFor();
 await page.screenshot({path:resolve(out,'portfolio-desktop-loaded.png'),fullPage:true,animations:'disabled'});
 await page.setViewportSize({width:390,height:844});await page.screenshot({path:resolve(out,'portfolio-mobile-loaded.png'),fullPage:true,animations:'disabled'});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 await writeFile(resolve(out,'PORTFOLIO_READBACK.json'),JSON.stringify({status:'PASS',cash:'2.00 USDC',xiAERO:'20.00',aXiAERO:'5.00',overflow:false,errors,external},null,2)+'\n');console.log('PASS: current portfolio reads verified on desktop/mobile');
}catch(e){await page.screenshot({path:resolve(out,'PORTFOLIO_FAILURE.png'),fullPage:true});throw e;}finally{await browser.close();}
