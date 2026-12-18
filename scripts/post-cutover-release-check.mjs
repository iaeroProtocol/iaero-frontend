// Local compiled Pages rehearsal. Outbound traffic is intercepted; no account,
// cloud binding, production database, collector or real wallet is touched.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir,mkdtemp,stat} from 'node:fs/promises';
import {resolve,extname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {Miniflare,Log,LogLevel} from 'miniflare';
import {yieldPosition} from '../server/yield-engine.ts';

const root=resolve(process.env.IAERO_ARTIFACT_ROOT??'.release/pages');
const output=resolve(process.env.RELEASE_CHECK_OUTPUT??'artifacts/post-cutover-release-check');
await mkdir(output,{recursive:true});
const origin='https://app.iaero.finance',checks=[],outbound=[];
const record=(name,details={})=>checks.push({name,pass:true,...details});
const mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
const mf=new Miniflare({
 modules:true,scriptPath:root+'/_worker.js',compatibilityDate:'2026-07-30',compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],host:'127.0.0.1',port:0,log:new Log(LogLevel.NONE),
 d1Databases:{YIELD_DB:'post-cutover-isolated-rehearsal'},d1Persist:await mkdtemp(join(tmpdir(),'iaero-cutover-rehearsal-')),
 bindings:{BASE_READ_RPC_URLS:JSON.stringify(['https://observer-a.invalid/read','https://observer-b.invalid/read']),APP_ALLOWED_ORIGINS:JSON.stringify([origin]),COLLECTOR_ENABLED:'false'},
 outboundService:async request=>{
  const url=new URL(request.url),body=await request.text();let payload;try{payload=JSON.parse(body);}catch{}
  outbound.push({host:url.hostname,methods:(Array.isArray(payload)?payload:[payload]).map(v=>v?.method)});
  if(!['observer-a.invalid','observer-b.invalid'].includes(url.hostname))return Response.json({error:'Outbound traffic disabled in rehearsal'},{status:503});
  const reply=v=>v?.method==='eth_chainId'?{jsonrpc:'2.0',id:v.id,result:'0x2105'}:{jsonrpc:'2.0',id:v?.id,error:{code:-32601,message:'Mock method unavailable'}};
  return Response.json(Array.isArray(payload)?payload.map(reply):reply(payload));
 },
 serviceBindings:{ASSETS:async request=>{
  const url=new URL(request.url);let path=resolve(root,'.'+decodeURIComponent(url.pathname));
  if(path!==root&&!path.startsWith(root+'/'))return new Response('Not found',{status:404});
  try{if(!(await stat(path)).isFile())path=root+'/index.html';}catch{if(extname(path))return new Response('Not found',{status:404});path=root+'/index.html';}
  return new Response(await readFile(path),{headers:{'content-type':mime[extname(path)]??'application/octet-stream'}});
 }}
});
try{
 const db=await mf.getD1Database('YIELD_DB');
 for(const name of ['0001_yield.sql','0002_claim_assessments.sql','0003_bootstrap_cache.sql'])for(const sql of (await readFile('worker/migrations/'+name,'utf8')).split(/;\s*\n/).filter(s=>s.trim()))await db.exec(sql+';');
 const report={version:1,readAtMs:Date.now(),marker:'local-compiled-worker-rehearsal'},legacy={version:1,chainId:8453,complete:false,readAtMs:Date.now(),errors:['Local rehearsal index']};
 await db.prepare('INSERT INTO yield_reports VALUES(?,?,?)').bind(yieldPosition,JSON.stringify(report),report.readAtMs).run();
 await db.prepare('INSERT INTO legacy_indexes VALUES(?,?,?)').bind(yieldPosition,JSON.stringify(legacy),legacy.readAtMs).run();
 const request=(path,options)=>mf.dispatchFetch(origin+path,options);
 const index=await request('/');assert.equal(index.status,200);assert.match(await index.text(),/id="root"/);record('Compiled Worker serves the production index through ASSETS');
 const config=await (await request('/frontend-config.json')).json();assert.equal(config.stage,'production');assert.equal(config.protocolDataOrigin,null);assert.match(config.sourceCommit,/^[a-f0-9]{40}$/);record('Release config selects same-origin production APIs and a real source commit',{sourceCommit:config.sourceCommit});
 for(const path of ['/private.map','/.env','/assets/.private','/assets/missing.js.map'])assert.equal((await request(path)).status,404);record('Compiled Worker refuses maps and hidden paths');
 assert.equal((await request('/api/contracts',{headers:{origin:'https://foreign.invalid'}})).status,403);
 assert.equal((await mf.dispatchFetch('https://foreign.invalid/api/contracts')).status,403);record('Both foreign request origins and foreign application hosts are rejected');
 assert.equal((await request('/api/no-such-route')).status,404);record('Unknown API routes return 404');
 const forbidden=['eth_sendTransaction','eth_sendRawTransaction','personal_sign','eth_sign','eth_signTypedData_v4','wallet_switchEthereumChain','debug_traceTransaction','anvil_setBalance'];
 for(const method of forbidden){const r=await request('/api/base',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:[]})});assert.equal(r.status,400,method);}
 assert.equal(outbound.length,0);record('Eight wallet, broadcast, signing and debug methods fail before outbound traffic');
 for(const body of ['{',JSON.stringify([{jsonrpc:'2.0',id:1,method:'eth_chainId',params:[]},{jsonrpc:'2.0',id:2,method:'eth_sendTransaction',params:[]}])])assert.equal((await request('/api/base',{method:'POST',body})).status,400);
 assert.equal((await request('/api/base',{method:'POST',body:' '.repeat(100001)})).status,413);assert.equal(outbound.length,0);record('Malformed, mixed write batches and oversized bodies fail without a provider call');
 const read=await request('/api/base',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:71,method:'eth_chainId',params:[]})});assert.equal(read.status,200);assert.equal((await read.json()).result,'0x2105');assert(outbound.length>0);assert(outbound.every(v=>v.methods.every(m=>m==='eth_chainId')));record('Canonical allowed read reaches only the intercepted mock observers');
 const first=await request('/api/protocol-yield'),second=await request('/api/protocol-yield',{headers:{cookie:'unrelated-visitor'}});assert.equal(first.status,200);const firstBody=await first.json();assert.deepEqual(firstBody,{...report,sharedHistory:true,syncing:false,syncUnavailable:false});assert.deepEqual(await second.json(),firstBody);record('Public protocol report is shared consistently across unrelated visitors');
 const old=await request('/api/legacy-history');assert.equal(old.status,200);assert.deepEqual(await old.json(),legacy);record('Legacy history uses the same bound local D1 without reindexing');
 for(const path of ['/api/protocol-yield','/api/legacy-history']){const head=await request(path,{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');assert.equal((await request(path,{method:'POST',body:'{}'})).status,405);}record('History routes support HEAD and refuse writes');
 for(const [name,expected] of [['x-content-type-options','nosniff'],['x-frame-options','DENY'],['referrer-policy','strict-origin-when-cross-origin']])assert.equal(first.headers.get(name),expected);record('Compiled API responses carry the required security headers');
 for(const table of ['yield_claims','yield_snapshots','yield_valuations','yield_meta'])assert.equal((await db.prepare('SELECT count(*) AS n FROM '+table).first()).n,0);
 assert.equal((await db.prepare('SELECT data FROM yield_reports WHERE position=?').bind(yieldPosition).first()).data,JSON.stringify(report));record('Read-only rehearsal leaves historical facts and saved report unchanged');
 const result={status:'PASS',checks,sourceCommit:config.sourceCommit,artifactRoot:root,workerSha256:createHash('sha256').update(await readFile(root+'/_worker.js')).digest('hex'),outbound,realExternalRequests:0,realTransactions:0,cloudPublished:false,limitations:['Isolated local D1 and synthetic public records; no production D1 migration, backup or binding mutation.','Secrets absent; authenticated external quote feeds and live WalletConnect handoff require production smoke verification after an authorized publish.']};
 await writeFile(output+'/RESULT.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({status:'PASS',checks:checks.length,realExternalRequests:0,realTransactions:0}));
}catch(error){await writeFile(output+'/FAILURE.json',JSON.stringify({error:String(error),stack:error.stack,checks,outbound},null,2)+'\n');throw error;}finally{await mf.dispose();}
