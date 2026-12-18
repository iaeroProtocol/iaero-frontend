// Website audit 17 Nov 2026: D extra (a missing static file is a no-store 404,
// never the SPA page) and D-M5 (the apex host's pages move to app.iaero.finance).
import {describe,it,expect,vi} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as pagesModule from '../worker/pages';
import {createPagesHandler,type PagesEnv} from '../worker/pages';
// @ts-ignore -- a plain .mjs build script without a declaration file; typed below.
import * as buildPages from '../scripts/build-pages.mjs';
const {routesFor,publicFiles}=buildPages as {routesFor:(files:string[])=>{version:number;include:string[];exclude:string[]};publicFiles:(dir:string)=>Promise<string[]>};
import {isRoutingRuleMatch} from '../node_modules/wrangler/templates/pages-dev-util';

const spa=()=>new Response('<!doctype html><div id=root></div>',{status:200,headers:{'content-type':'text/html; charset=utf-8','cache-control':'public, max-age=14400'}});
const envWith=(fetch:(r:Request)=>Promise<Response>)=>({BASE_READ_RPC_URLS:'["https://a.example/r","https://b.example/r"]',APP_ALLOWED_ORIGINS:'["https://app.iaero.finance","https://iaero.finance"]',ASSETS:{fetch:vi.fn(fetch)},YIELD_DB:{} as any}) as PagesEnv;
// Pages' answer: the real files, else the SPA page (Pages has no 404.html here).
const files:Record<string,()=>Response>={'/mark.svg':()=>new Response('<svg/>',{status:200,headers:{'content-type':'image/svg+xml','cache-control':'public, max-age=0, must-revalidate',etag:'"m"'}}),'/fonts/manrope-latin.woff2':()=>new Response('font',{status:200,headers:{'content-type':'font/woff2'}})};
const pages=()=>envWith(async r=>(files[new URL(r.url).pathname]??spa)());
const get=(url:string,init:RequestInit={})=>new Request(url,init);

describe('missing static files (D extra)',()=>{
 it.each(['/favicon.ico','/apple-touch-icon.png','/apple-touch-icon-precomposed.png','/fonts/missing.woff2','/fonts/Manrope.ttf','/robots.txt','/wp-login.php','/deep/path/logo.webp'])('%s is a 404 nobody caches, not the SPA page',async path=>{
  const reply=await createPagesHandler()(get('https://app.iaero.finance'+path),pages());
  expect(reply.status).toBe(404);expect(reply.headers.get('cache-control')).toBe('no-store');expect(reply.headers.get('content-type')).toMatch(/^text\/plain/);expect(await reply.text()).toBe('Not found');
 });
 it('passes a real file through unchanged (status, type, caching, body)',async()=>{
  for(const path of Object.keys(files)){
   const reply=await createPagesHandler()(get('https://app.iaero.finance'+path),pages()),expected=files[path]();
   expect(reply.status).toBe(200);expect([...reply.headers]).toEqual([...expected.headers]);expect(await reply.text()).toBe(await expected.text());
  }
  const notModified=await createPagesHandler()(get('https://app.iaero.finance/mark.svg'),envWith(async()=>new Response(null,{status:304})));expect(notModified.status).toBe(304);
 });
 it('still serves the SPA page for page paths, with Pages\' own headers',async()=>{
  for(const path of ['/','/portfolio','/stake/claim']){const reply=await createPagesHandler()(get('https://app.iaero.finance'+path),pages());expect(reply.status).toBe(200);expect(reply.headers.get('content-type')).toMatch(/^text\/html/);expect(reply.headers.get('cache-control')).toBe('public, max-age=14400');}
 });
 it('derives _routes.json from the build output: dotted paths reach the Worker, real files and page paths do not',()=>{
  const dir=mkdtempSync(join(tmpdir(),'audit-routes-'));
  for(const f of ['index.html','mark.svg','frontend-config.json','rift-notify-sw.js','fonts/manrope-latin.woff2','fonts/OFL-Manrope.txt','assets/index-abc.js','_worker.js','_headers'])
   {mkdirSync(join(dir,f.split('/').slice(0,-1).join('/')),{recursive:true});writeFileSync(join(dir,f),'x');}
  return publicFiles(dir).then(found=>{
   const routes=routesFor(found);
   expect(routes.include).toEqual(['/api/*','/assets/*','/','/index.html','/*.*']);
   expect(routes.exclude).toEqual(['/fonts/OFL-Manrope.txt','/fonts/manrope-latin.woff2','/frontend-config.json','/mark.svg','/rift-notify-sw.js']);
   const worker=(path:string)=>!routes.exclude.some(r=>isRoutingRuleMatch(path,r))&&routes.include.some(r=>isRoutingRuleMatch(path,r));
   for(const path of ['/favicon.ico','/fonts/missing.woff2','/apple-touch-icon.png','/api/base','/assets/index-abc.js','/','/index.html'])expect(worker(path),path).toBe(true);
   for(const path of ['/mark.svg','/fonts/manrope-latin.woff2','/frontend-config.json','/rift-notify-sw.js','/portfolio','/stake/claim'])expect(worker(path),path).toBe(false);
   expect(routes.include.length+routes.exclude.length).toBeLessThanOrEqual(100);
  });
 });
 it('fails the build rather than route a real file it cannot exclude',()=>{
  expect(()=>routesFor(['/a file.png'])).toThrow(/not supported/);
  expect(()=>routesFor(Array.from({length:96},(_,i)=>'/f'+i+'.png'))).toThrow(/Too many/);
 });
});

it('exports only handlers from the Pages Worker module (workerd refuses any other named export at startup)',()=>{
 for(const [name,value] of Object.entries(pagesModule))expect(typeof value==='function'||name==='default'&&typeof (value as any)?.fetch==='function',name).toBe(true);
});
describe('apex redirect (D-M5)',()=>{
 it.each([['/','/'],['/?ref=x&b=2','/?ref=x&b=2'],['/index.html','/index.html'],['/portfolio?x=1','/portfolio?x=1']])('GET https://iaero.finance%s moves permanently to the app host with the same path and query',async(path,target)=>{
  const env=pages(),reply=await createPagesHandler()(get('https://iaero.finance'+path),env);
  expect(reply.status).toBe(301);expect(reply.headers.get('location')).toBe('https://app.iaero.finance'+target);expect(env.ASSETS.fetch).not.toHaveBeenCalled();
 });
 it('redirects HEAD too, but never other methods',async()=>{
  expect((await createPagesHandler()(get('https://iaero.finance/',{method:'HEAD'}),pages())).status).toBe(301);
  expect((await createPagesHandler()(get('https://iaero.finance/',{method:'POST',body:'x'}),pages())).status).toBe(200);
 });
 it.each(['https://app.iaero.finance/','https://iaero-frontend.pages.dev/','https://cb752437.iaero-frontend.pages.dev/','https://audit-fix-server.iaero-frontend.pages.dev/?x=1','https://www.iaero.finance.evil.example/'])('never redirects %s',async url=>{
  const reply=await createPagesHandler()(get(url),pages());expect(reply.status).toBe(200);expect(reply.headers.get('location')).toBeNull();expect(await reply.text()).toContain('<div id=root>');
 });
 it('leaves the apex /api/* and /assets/* exactly as before',async()=>{
  const read=vi.fn(async()=>Response.json({ok:true})),handler=createPagesHandler({readApi:read as any});
  const api=await handler(get('https://iaero.finance/api/contracts'),pages());expect(api.status).toBe(200);expect(read).toHaveBeenCalledTimes(1);
  const asset=await handler(get('https://iaero.finance/assets/index-OK.js'),envWith(async()=>new Response('export{}',{status:200,headers:{'content-type':'application/javascript'}})));
  expect(asset.status).toBe(200);expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  const missing=await handler(get('https://iaero.finance/assets/gone.js'),pages());expect(missing.status).toBe(404);
  // A missing file on the apex is a 404 there, not a redirect.
  const icon=await handler(get('https://iaero.finance/favicon.ico'),pages());expect(icon.status).toBe(404);expect(icon.headers.get('location')).toBeNull();
 });
});
