import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {xiaeroFixture} from './xiaero-fixture.mjs';
const url=process.env.PREVIEW_URL??'http://127.0.0.1:4381';
const f=await xiaeroFixture(url),{page,state,browser,writes,errors,external}=f;
state.blockTimestamp=BigInt(Math.floor(Date.now()/1000));page.setDefaultTimeout(20000);
try{
 await page.goto(url+'/#liq');await page.getByRole('button',{name:'Connect wallet',exact:true}).first().click();await page.getByRole('button',{name:'Test Browser Wallet',exact:true}).click();
 const claim=page.getByRole('button',{name:'Claim all LIQ rewards',exact:true});await claim.waitFor();await claim.click();await page.getByRole('dialog').getByRole('button',{name:'Confirm in wallet',exact:true}).click();await page.getByRole('heading',{name:'Confirmed on Base.',exact:true}).waitFor();await page.getByRole('button',{name:'Back to LIQ staking',exact:true}).click();
 await page.getByRole('heading',{level:1,name:'More from your LIQ.',exact:true}).waitFor();assert.equal(await page.getByRole('dialog').count(),0);assert.equal(new URL(page.url()).hash,'#liq');assert(writes.length>0);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 const out=resolve('artifacts/post-cutover-overview');await mkdir(out,{recursive:true});await writeFile(resolve(out,'LIQ_RETURN.json'),JSON.stringify({status:'PASS',returnedTo:'#liq',extraDialogs:0,mockedWalletWrites:writes.map(w=>({name:w.name,to:w.to})),errors,external},null,2)+'\n');console.log('PASS: successful LIQ claim returns to inline LIQ page without an extra dialog');
}catch(e){const out=resolve('artifacts/post-cutover-overview');await mkdir(out,{recursive:true});await page.screenshot({path:resolve(out,'LIQ_RETURN_FAILURE.png'),fullPage:true});throw e;}finally{await browser.close();}
