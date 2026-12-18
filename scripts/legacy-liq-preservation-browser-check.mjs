import{chromium}from'playwright-core';import assert from'node:assert/strict';import{mkdir,writeFile}from'node:fs/promises';import{resolve}from'node:path';
const origin=process.env.LIQ_PREVIEW_ORIGIN??'http://127.0.0.1:4395',out=resolve('../checks/legacy-preservation-browser');await mkdir(out,{recursive:true});
const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true}),results=[],errors=[];
try{for(const width of[1440,390,320]){
 const context=await browser.newContext({viewport:{width,height:900},acceptDownloads:true}),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',async route=>{if(new URL(route.request().url()).origin!==origin){await route.abort();return;}await route.continue();});
 await page.goto(origin+'/test/browser/legacy-liq-preservation.html');await page.getByRole('tab',{name:'Withdraw old LIQ',exact:true}).click();
 await page.getByRole('button',{name:'Save legacy reward record',exact:true}).waitFor();
 const review=page.getByRole('button',{name:'Review LIQ withdrawal',exact:true});await page.getByRole('textbox',{name:'LIQ to withdraw',exact:true}).fill('1500000');assert(await review.isDisabled());
 const pending=page.waitForEvent('download');await page.getByRole('button',{name:'Save legacy reward record',exact:true}).click();const download=await pending;await download.saveAs(resolve(out,'wallet-record-'+width+'.json'));assert(await review.isDisabled());
 await page.getByRole('checkbox').check();await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Review LIQ withdrawal'&&!b.disabled));
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'Horizontal overflow at '+width);
 await page.screenshot({path:resolve(out,'record-ready-'+width+'.png'),fullPage:true,animations:'disabled'});
 await review.click();const dialog=page.getByRole('dialog');await dialog.getByRole('button',{name:'Confirm in wallet',exact:true}).click();await dialog.getByRole('heading',{name:'Confirmed on Base.',exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.__syntheticPrincipalSends),1);results.push({width,downloadAndAcknowledgementRequired:true,principalWithdrawalPassed:true,noHorizontalOverflow:true});await context.close();
 }assert.deepEqual(errors,[]);await writeFile(resolve(out,'RESULTS.json'),JSON.stringify({results,errors,fixtureOnly:true,realWalletSends:0},null,2)+'\n');console.log(JSON.stringify({checks:results.length,errors,fixtureOnly:true}));
}finally{await browser.close();}
