// READ-ONLY check of the website's Ink yield source (16 Nov 2026). Not part of the app.
// It builds the Ink context exactly as the server does (yieldReadSources -> context from
// server/yield-engine.ts), then runs the server's own claim-history scan for #1584 from the
// configured historyFromBlock to the finalized head, and the server's pending-reward read.
// It sends no transaction and writes nothing. It prints counts, blocks and token amounts only:
// never a URL, key or token. Every output path (console, both standard streams, uncaught
// errors) removes anything URL-shaped, and an error prints only its name and short code.
//
// Paid run (the lead), from frontend/:
//   bash <vote-planner>/scripts/with-paid-rpc.sh node scripts/ink-yield-read-only-check.mjs
//   (reads VOTE_PLANNER_PAID_RPC_BASE), or INK_CHECK_BASE_RPC_URL=<Base Alchemy URL> node scripts/ink-yield-read-only-check.mjs
// Public smoke test (no key; Ink's public RPC serves only 1,000-block log ranges):
//   INK_CHECK_INK_RPC_URL=https://rpc-gel.inkonchain.com INK_CHECK_FROM_BLOCK=<block> INK_CHECK_LOG_CHUNK=1000 node scripts/ink-yield-read-only-check.mjs

// Output safety first (review L1): an RPC library error message carries the full request URL,
// and a paid URL carries its key in the path. Nothing below may print a URL.
const redact=text=>String(text).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>]*/gi,'<url removed>');
class CheckError extends Error{}
const safeError=e=>{
 if(e instanceof CheckError)return redact(e.message);
 const name=typeof e?.name==='string'&&/^[A-Za-z]{1,60}$/.test(e.name)?e.name:'Error';
 const code=typeof e?.message==='string'&&/^yield_[a-z_]{1,60}$/.test(e.message)?' '+e.message:'';
 const status=Number.isInteger(e?.status)?' HTTP '+e.status:Number.isInteger(e?.cause?.status)?' HTTP '+e.cause.status:'';
 const rpc=Number.isInteger(e?.code)?' code '+e.code:'';
 return name+code+status+rpc;
};
const streams={out:process.stdout.write.bind(process.stdout),err:process.stderr.write.bind(process.stderr)};
process.stdout.write=(chunk,...rest)=>streams.out(redact(chunk),...rest);
process.stderr.write=(chunk,...rest)=>streams.err(redact(chunk),...rest);
const line=(write,args)=>write(args.map(a=>a instanceof Error?safeError(a):redact(a)).join(' ')+'\n');
for(const m of ['log','info','debug'])console[m]=(...a)=>line(streams.out,a);
for(const m of ['error','warn','trace'])console[m]=(...a)=>line(streams.err,a);
const fail=e=>{line(streams.err,['check failed:',safeError(e)]);process.exit(1);};
process.on('uncaughtException',fail);process.on('unhandledRejection',fail);

async function main(){
 const {formatUnits}=await import('viem');
 const {default:policy}=await import('../config/protocol-yield.json',{with:{type:'json'}});
 const {default:registry}=await import('../config/base.registry.json',{with:{type:'json'}});
 const {context,pending,scanYieldHistory,yieldReadSources}=await import('../server/yield-engine.ts');
 const {blankLedger,effectiveClaim}=await import('../src/protocol-data/yield-model.ts');
 const env=process.env,baseUrl=env.INK_CHECK_BASE_RPC_URL??env.VOTE_PLANNER_PAID_RPC_BASE,inkOverride=env.INK_CHECK_INK_RPC_URL;
 const host=u=>{try{return new URL(u).hostname;}catch{return 'invalid URL';}};
 const configured=policy.chains.find(c=>c.key==='ink');if(!configured)throw new CheckError('Ink is not configured in config/protocol-yield.json');
 let urls;
 if(inkOverride){urls=[inkOverride];console.log('Ink source: override host',host(inkOverride),'(smoke test; not the production derivation)');}
 else{
  if(!baseUrl)throw new CheckError('Set INK_CHECK_BASE_RPC_URL (or run under with-paid-rpc.sh) to the Base Alchemy URL; it is never printed.');
  urls=yieldReadSources([baseUrl]).find(s=>s.source.chainId===57073)?.urls??[];
  console.log('Ink source derived as the server does:',urls.length?urls.map(host).join(', '):'NONE (the Base URL is not an Alchemy Base URL)');
  if(env.VOTE_PLANNER_PAID_RPC_INK)console.log('derived Ink URL equals the wrapper\'s paid Ink URL:',urls[0]===env.VOTE_PLANNER_PAID_RPC_INK);
 }
 const from=env.INK_CHECK_FROM_BLOCK??configured.historyFromBlock,chunk=Number(env.INK_CHECK_LOG_CHUNK??configured.logChunkBlocks);
 if(!/^\d+$/.test(from)||!Number.isSafeInteger(chunk)||chunk<1)throw new CheckError('INK_CHECK_FROM_BLOCK / INK_CHECK_LOG_CHUNK invalid');
 const source={...configured,historyFromBlock:from,logChunkBlocks:chunk};
 console.log('config: historyFromBlock',configured.historyFromBlock,'logChunkBlocks',configured.logChunkBlocks,'| this run: from',from,'chunk',chunk);

 if(baseUrl&&!inkOverride){
  const root=await context(policy.chains.find(c=>c.key==='base'),[baseUrl]);
  const ids=await root.read(registry.aero.voter,'function allocationChainIds(uint256) view returns(uint256[])',[BigInt(policy.positionId)]);
  console.log('Base root: finalized block',root.block.toString(),'| #1584 allocationChainIds',ids.map(String).join(', '),'| every allocated chain configured:',ids.every(id=>policy.chains.some(c=>BigInt(c.chainId)===id)));
 }

 if(!urls.length)throw new CheckError('No Ink source: the website would list Ink as unavailable. Stopping.');
 const started=Date.now(),ctx=await context(source,urls);
 console.log('Ink context: chainId',ctx.source.chainId,'| providers',ctx.clients.length,'| finalized block',ctx.block.toString(),'| finalized age',Math.round(Date.now()/1000-ctx.timestamp),'s | FACTORY_REGISTRY',ctx.factory);
 // Count the server's eth_getLogs requests and any range refusals (the server splits a refused range in two).
 const calls={getLogs:0,refused:0};
 for(const c of ctx.clients){const request=c.request.bind(c);c.request=async args=>{if(args?.method!=='eth_getLogs')return request(args);calls.getLogs++;try{return await request(args);}catch(e){calls.refused++;throw e;}};}
 const state=blankLedger(policy.positionId);let runs=0;
 while(!state.cursors[57073]?.complete){
  runs++;await scanYieldHistory(ctx,state);const cursor=state.cursors[57073];
  console.log(' scan run',runs,'(the recorder does one per 5 min): indexed through',cursor.block,'complete',cursor.complete,'| eth_getLogs',calls.getLogs,'refused',calls.refused);
  if(runs>200)throw new CheckError('stopped after 200 scan runs');
 }
 const cursor=state.cursors[57073];
 console.log('history scan: blocks',from,'->',cursor.block,'| scan runs',runs,'| eth_getLogs calls',calls.getLogs,'| range refusals',calls.refused,'| gauges known (seeds + GaugesAllocated)',cursor.gauges.length,cursor.gauges.join(', '));
 const claims=state.claims.map(c=>effectiveClaim(state,c));
 console.log('#1584 Ink claims:',claims.length);
 for(const c of claims)console.log(' ',c.block,c.kind,c.decimals===null?c.amount+' raw':formatUnits(BigInt(c.amount),c.decimals),c.symbol,'| recipient recognised',c.recipientRecognised,'| exact USDC value',c.valueUsdcWad===null?'none':formatUnits(BigInt(c.valueUsdcWad),18));
 const p=await pending(ctx,state);
 console.log('pending rewards at finalized block',ctx.block.toString()+':',p.assets.length,'token(s)'+(p.errors.length?' | errors: '+p.errors.join(' '):' | no read errors'));
 for(const a of p.assets)console.log(' ',a.decimals===null?a.amount+' raw':formatUnits(BigInt(a.amount),a.decimals),a.symbol,a.token,'| exact USDC value',a.valueUsdcWad===null?'none (priced by the recorder)':formatUnits(BigInt(a.valueUsdcWad),18));
 console.log('done in',Math.round((Date.now()-started)/1000),'s');
}
main().catch(fail);
