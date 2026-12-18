import {createReadRpcFetch} from './read-rpc-fetch.ts';
// Node-only app queue; the scheduled recorder retains its separate policy.
const readRpcFetch=createReadRpcFetch({alchemyBurst:true,states:new Map()});
import {allowApiRequest,configuredBaseReads,clientAddressResolver} from './access-policy.ts';
import {liqYield} from './liq-yield.ts';
import {withLiqV3YieldBasis,liqYieldReadFetch} from './liq-v3-yield-basis.ts';
import liqConfiguration from '../public/liq-v3-config.json' with {type:'json'};
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createPublicClient,http,isAddress,keccak256,parseAbi} from 'viem';
import {base} from 'viem/chains';
import registry from '../config/base.registry.json' with {type:'json'};
import {estimateTokenValue,valueInput,type TokenValue} from './reward-value.ts';
import tokenFilter from '../config/spam-tokens.base.json' with {type:'json'};
import {readProtocolMarketMetrics} from './protocol-metrics.ts';
import {protocolYield,syncProtocolYield,yieldHistory} from './protocol-yield.ts';
import deployment from '../config/saero.deployment.json' with {type:'json'};
import {inspectBootstrap} from './bootstrap.ts';
import {legacyHistory,syncLegacyHistory} from './legacy-history.ts';
import {checkQuoteServiceResponse,SweepQuoteError} from './sweep-quote.ts';
import {AXIAERO_HISTORY_PATH,HistoryRequestError,parseHistoryQuery,readAxiaeroHistory} from './axiaero-history.ts';
import {AXIAERO_PUBLIC_PATH,readPublicAxiaeroReport} from './axiaero-public.ts';

import {canonicalReadRequest,scrubReadResponse as scrub} from './read-rpc-policy.ts';
import {readBoundedJson} from './read-rpc-relay.ts';
export {canonicalReadRequest} from './read-rpc-policy.ts';
const json=(value:unknown)=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?v.toString():v);
let settings:Promise<string[]>|undefined;
async function rpcSettings(){
  settings??=(async()=>{
    if(process.env.BASE_READ_RPC_URLS)return configuredBaseReads(process.env.BASE_READ_RPC_URLS);
    // Server-only, exact previously authorized RPC settings. No wallet key is selected.
    const raw=await readFile(resolve(process.cwd(),'../../protocol/.env'),'utf8');
    const get=(name:string)=>{
      const match=raw.match(new RegExp('^\\s*(?:export\\s+)?'+name+'\\s*=\\s*(.*)$','m'));
      if(!match)throw Error('Base read connection is not configured.');
      return match[1].trim().replace(/^["']|["']$/g,'');
    };
    const urls=configuredBaseReads(JSON.stringify([get('RPC_URL')]));
    return urls;
  })();
  return settings;
}

let active=0;const waiting:(()=>void)[]=[];
async function bounded<T>(run:()=>Promise<T>){
  if(active>=6){if(waiting.length>=100)throw Error('Read service is busy.');await new Promise<void>(r=>waiting.push(r));}else active++;
  try{return await run();}finally{const next=waiting.shift();if(next)next();else active--;}
}
let bootCache:{at:number;data:any}|undefined,bootInFlight:Promise<any>|undefined,axiPublicCache:{expiresAt:number;data:any}|undefined,axiPublicInFlight:Promise<any>|undefined;
const valueCache=new Map<string,{at:number;pending:Promise<TokenValue>}>();
async function readBootstrap(){
  const urls=await rpcSettings();
  const clients=urls.map(url=>createPublicClient({chain:base,transport:http(url,{timeout:20000,retryCount:0,fetchFn:readRpcFetch}),ccipRead:false}));
  const data=await inspectBootstrap(clients as any,bounded);
  const result={...data,tokenFilter};bootCache={at:Date.now(),data:result};return result;
}
export async function publicBootstrap(force=false){
  if(!force&&bootCache&&Date.now()-bootCache.at<60000)return bootCache.data;
  bootInFlight??=readBootstrap().finally(()=>{bootInFlight=undefined;});return bootInFlight;
}

let yieldTimer:ReturnType<typeof setInterval>|undefined;
export function baseApiMiddleware(options:{publicOrigin?:string;collect?:boolean;clientAddress?:ReturnType<typeof clientAddressResolver>}={}){
  const clientAddress=options.clientAddress??clientAddressResolver();
  // Read-only recorder continues while this local server runs, including without an open browser.
  if(options.collect!==false&&!yieldTimer&&!process.env.VITEST){
    const legacyTick=()=>{void rpcSettings().then(syncLegacyHistory).then(state=>{if(!state.complete){const timer=setTimeout(legacyTick,15000);timer.unref();}}).catch(()=>{});};
    const tick=()=>{void rpcSettings().then(urls=>syncProtocolYield(urls,()=>publicBootstrap())).catch(()=>{});legacyTick();};
    const initial=setTimeout(tick,10000);initial.unref();yieldTimer=setInterval(tick,300000);yieldTimer.unref();
  }
  return async(req:IncomingMessage,res:ServerResponse,next:()=>void)=>{
    const path=req.url?.split('?')[0];if(!['/api/base','/api/contracts','/api/sweep/quote','/api/rewards/value','/api/liq-yield','/api/protocol-yield','/api/protocol-yield/summary','/api/protocol-yield/history','/api/rift/holdings','/api/legacy-history',AXIAERO_HISTORY_PATH,AXIAERO_PUBLIC_PATH].includes(path??''))return next();
    const respond=(status:number,body:unknown)=>{res.statusCode=status;res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');res.end(req.method==='HEAD'?'':json(body));};
    const isGetOrHead=req.method==='GET'||req.method==='HEAD';
    try{
      const host=req.headers.host??'',fetchSite=typeof req.headers['sec-fetch-site']==='string'?req.headers['sec-fetch-site'].toLowerCase():undefined;
      if(!allowApiRequest(host,req.headers.origin,options.publicOrigin)||fetchSite&&fetchSite!=='same-origin'&&fetchSite!=='none')return respond(403,{error:'Local same-origin requests only.'});
      if(path===AXIAERO_PUBLIC_PATH){
        if(!isGetOrHead)return respond(405,{error:'GET only.'});
        if(axiPublicCache&&Date.now()<axiPublicCache.expiresAt)return respond(200,axiPublicCache.data);
        axiPublicInFlight??=(async()=>{
          const urls=await rpcSettings();
          const readOne=(rpcUrl:string)=>bounded(()=>readPublicAxiaeroReport(createPublicClient({chain:base,transport:http(rpcUrl,{timeout:20000,retryCount:0,batch:{batchSize:6,wait:0},fetchFn:readRpcFetch}),ccipRead:false}) as any));
          const isDegraded=(v:any)=>!!(v?.yields?.realized&&'error' in v.yields.realized);
          const at=Date.now();
          let data:any,usedPrimary=true;
          try{data=await readOne(urls[0]);}
          catch(err){if(urls.length<2)throw err;usedPrimary=false;data=await readOne(urls[1]);}
          if(usedPrimary&&isDegraded(data)&&urls.length>=2){
            try{const alt=await readOne(urls[1]);if(!isDegraded(alt))data=alt;}catch{/* Keep primary degraded report for short retry TTL. */}
          }
          axiPublicCache={expiresAt:isDegraded(data)?Math.min(Date.now()+5000,at+105000):at+60000,data};
          return data;
        })().finally(()=>{axiPublicInFlight=undefined;});
        return respond(200,await axiPublicInFlight);
      }
      if(path===AXIAERO_HISTORY_PATH){
        if(req.method!=='GET')return respond(405,{error:'GET only.'});
        let query;try{query=parseHistoryQuery(new URL(req.url!,'http://'+host).searchParams);}catch{return respond(400,{error:'Invalid aXiAERO history request.'});}
        const [url]=await rpcSettings(),client=createPublicClient({chain:base,transport:http(url,{timeout:20000,retryCount:0,batch:{batchSize:10,wait:0},fetchFn:readRpcFetch}),ccipRead:false});
        try{return respond(200,await bounded(()=>readAxiaeroHistory((method,params)=>client.request({method,params} as any),query)));}
        catch(error){if(error instanceof HistoryRequestError)return respond(error.status,{error:error.message});throw error;}
      }
      if(path==='/api/liq-yield'){if(!isGetOrHead)return respond(405,{error:'GET only.'});return respond(200,await liqYield(async()=>{const boot=await publicBootstrap(),budgetFetch=liqYieldReadFetch(readRpcFetch);return withLiqV3YieldBasis(boot,(await rpcSettings()).map(url=>createPublicClient({chain:base,transport:http(url,{timeout:20000,retryCount:0,fetchFn:budgetFetch}),ccipRead:false})),liqConfiguration);}));}
      if(path==='/api/legacy-history'){if(!isGetOrHead)return respond(405,{error:'GET only.'});void rpcSettings().then(syncLegacyHistory).catch(()=>{});return respond(200,await legacyHistory()??{status:'INDEXING',complete:false});}
      if(path==='/api/rift/holdings'){if(req.method!=='GET')return respond(405,{error:'GET only.'});const {GET}=await import('./rift-holdings.ts'),request=Object.assign(new Request('http://'+host+req.url,{headers:{'x-forwarded-for':clientAddress(req)}}),{nextUrl:new URL('http://'+host+req.url)}),reply=await GET(request);res.statusCode=reply.status;reply.headers.forEach((v,k)=>res.setHeader(k,v));res.end(await reply.text());return;}
      if(path==='/api/protocol-yield'||path==='/api/protocol-yield/summary'||path==='/api/protocol-yield/history'){
        if(!isGetOrHead)return respond(405,{error:'GET only.'});
        if(path.endsWith('/history')){res.setHeader('Content-Disposition','attachment; filename="iaero-protocol-yield-history.json"');return respond(200,await yieldHistory());}
        const report=await protocolYield(await rpcSettings(),()=>publicBootstrap());
        if(path==='/api/protocol-yield/summary')return respond(200,{...report,assets:[],claims:[],realised:undefined,chainTotals:undefined,receivedHistory:undefined});
        return respond(200,report);
      }
      if(path==='/api/rewards/value'){
        if(req.method!=='GET')return respond(405,{error:'GET only.'});
        let input;try{input=valueInput(new URL(req.url!,'http://'+host).searchParams);}catch{return respond(400,{error:'Invalid reward valuation request.'});}
        await publicBootstrap();
        const key=input.token.toLowerCase()+':'+input.amount+':'+input.decimals;
        let cached=valueCache.get(key);
        if(!cached||Date.now()-cached.at>=60000){
          const pending=estimateTokenValue(input,{usdc:registry.legacy.USDC as `0x${string}`,weth:registry.legacy.WETH as `0x${string}`},async(token,amount)=>{
            const url=new URL(registry.sweep.quoteEndpoint);
            for(const [name,value] of Object.entries({chainId:'8453',sellToken:token,sellAmount:amount.toString(),buyToken:registry.legacy.USDC,taker:registry.sweep.swapper,recipient:registry.sweep.swapper,slippageBps:'100'}))url.searchParams.set(name,value);
            return bounded(async()=>{const r=await fetch(url,{signal:AbortSignal.timeout(10000),redirect:'manual'});if(r.status>=300&&r.status<400){await r.body?.cancel();throw Error('Quote redirect refused');}if(!r.ok){await r.body?.cancel();throw Error('Quote unavailable');}return readBoundedJson(r,1_000_000);});
          });
          cached={at:Date.now(),pending};valueCache.set(key,cached);if(valueCache.size>1024)valueCache.delete(valueCache.keys().next().value!);
        }
        // Display-only numbers: never relay transaction calldata or approvals.
        return respond(200,await cached.pending);
      }
      if(path==='/api/sweep/quote'){
        if(req.method!=='GET')return respond(405,{error:'GET only.'});
        const input=new URL(req.url!,'http://'+host).searchParams,sellToken=input.get('sellToken')??'',sellAmount=input.get('sellAmount')??'',slippage=Number(input.get('slippageBps')),buyToken=input.get('buyToken')??registry.legacy.USDC,txOrigin=input.get('txOrigin')??undefined;
        if(txOrigin&&(!isAddress(txOrigin)||BigInt(txOrigin)===0n))return respond(400,{error:'Invalid transaction origin.'});
        if(!isAddress(sellToken)||BigInt(sellToken)===0n||!isAddress(buyToken)||![registry.legacy.USDC,registry.aero.token].some(a=>a.toLowerCase()===buyToken.toLowerCase())||[registry.legacy.iAERO,registry.legacy.stiAERO,buyToken].some(a=>a.toLowerCase()===sellToken.toLowerCase())||!/^\d{1,78}$/.test(sellAmount)||BigInt(sellAmount)<=0n||BigInt(sellAmount)>=2n**256n||!Number.isInteger(slippage)||slippage<10||slippage>1000)return respond(400,{error:'Invalid token, amount or slippage.'});
        const boot=await publicBootstrap();if(!boot.sweepReady)return respond(503,{error:'The deployed reward swapper is not verified.'});
        if(buyToken.toLowerCase()===registry.aero.token.toLowerCase()&&!boot.aeroCompoundReady)return respond(503,{error:'The new AERO output and compound route are not verified.'});
        // Existing public app proxy retains its own 0x credential. The local
        // browser never receives it, and cannot choose an arbitrary upstream.
        const upstream=new URL(registry.sweep.quoteEndpoint);
        for(const [key,value] of Object.entries({chainId:'8453',sellToken,sellAmount,buyToken,taker:registry.sweep.swapper,recipient:registry.sweep.swapper,slippageBps:String(slippage)}))upstream.searchParams.set(key,value);
        if(txOrigin)upstream.searchParams.set('txOrigin',txOrigin);
        const quote=await bounded(async()=>{const r=await fetch(upstream,{signal:AbortSignal.timeout(25000),redirect:'manual'});if(r.status>=300&&r.status<400){await r.body?.cancel();throw Error('Quote redirect refused');}const data=await readBoundedJson(r,1_000_000).catch(()=>null);checkQuoteServiceResponse(r.status,data);return data;});
        const txData=quote.transaction?.data,txValue=quote.transaction?.value===undefined||quote.transaction?.value===null?'0':String(quote.transaction.value),minBuy=quote.minBuyAmount===undefined||quote.minBuyAmount===null?'0':String(quote.minBuyAmount);
        if(quote.liquidityAvailable===false||typeof txData!=='string'||!/^0x(?:[0-9a-f]{2})+$/i.test(txData)||txData.length>131074||!isAddress(quote.transaction?.to)||String(quote.sellAmount)!==sellAmount||!/^\d{1,78}$/.test(String(quote.buyAmount))||BigInt(quote.buyAmount)<=0n||BigInt(quote.buyAmount)>=2n**256n||!/^(?:0|0x0+)$/i.test(txValue)||!/^\d{1,78}$/.test(minBuy)||BigInt(minBuy)>BigInt(quote.buyAmount))return respond(422,{code:'INVALID_EXECUTABLE_QUOTE',error:'The service did not return a valid executable quote.'});
        if(quote.sellToken&&String(quote.sellToken).toLowerCase()!==sellToken.toLowerCase()||quote.buyToken&&String(quote.buyToken).toLowerCase()!==buyToken.toLowerCase())return respond(422,{code:'INVALID_EXECUTABLE_QUOTE',error:'Quote tokens do not match the requested swap.'});
        return respond(200,{sellToken,sellAmount,buyToken,buyAmount:String(quote.buyAmount),minBuyAmount:minBuy,taker:registry.sweep.swapper,recipient:registry.sweep.swapper,transaction:{to:quote.transaction.to,data:txData,value:'0'},quotedAt:Date.now()});
      }
      if(path==='/api/contracts'){
        if(!isGetOrHead)return respond(405,{error:'GET only.'});
        const data=await publicBootstrap();
        if(new URL(req.url!,'http://'+host).searchParams.get('compact')==='1'){const {tokenFilter:_omit,...compact}=data;return respond(200,compact);}
        return respond(200,data);
      }
      if(req.method!=='POST')return respond(405,{error:'POST only.'});
      let body='';for await(const chunk of req){body+=chunk;if(body.length>100000)throw Error('Request too large.');}
      const parsed=JSON.parse(body),canonical=canonicalReadRequest(parsed);
      await publicBootstrap();
      const [url]=await rpcSettings();
      const result=await bounded(async()=>{
        const response=await readRpcFetch(url,{method:'POST',headers:{'content-type':'application/json'},body:canonical,redirect:'manual',signal:AbortSignal.timeout(25000)});
        if(response.status>=300&&response.status<400||!response.ok){await response.body?.cancel();throw Error('Base connection unavailable.');}
        return scrub(await readBoundedJson(response,4_000_000));
      });
      respond(200,result);
    }catch(error){
      if(error instanceof SweepQuoteError)return respond(error.status,{code:error.code,error:error.message});
      // Never return raw provider exceptions, endpoints, credential fragments or upstream text.
      if(path==='/api/base')respond(200,{jsonrpc:'2.0',id:null,error:{code:-32000,message:'Base read connection unavailable. Refresh and retry.'}});
      else if(path==='/api/sweep/quote')respond(503,{code:'QUOTE_SERVICE_UNAVAILABLE',error:'The 0x quote connection is temporarily unavailable. Retry later.'});
      else if(path==='/api/rewards/value')respond(503,{error:'Reward value is unavailable. Claims are unaffected.'});
      else respond(503,{error:'Verified Base read connection unavailable. New actions remain disabled.'});
    }
  };
}
