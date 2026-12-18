import {http,type Transport} from 'viem';
// JSON-RPC batching shares read round trips. Keep every outgoing body below
// the proxy's byte limit even when large simulations share a transport batch.
export const READ_BATCH_BYTES=90000;
export function createReadHttpFetch(fetcher:typeof fetch=fetch):typeof fetch{
 return (async(input:RequestInfo|URL,init?:RequestInit)=>{
  const body=init?.body??(input instanceof Request?await input.clone().text():undefined);
  if(typeof body!=='string'||new TextEncoder().encode(body).length<=READ_BATCH_BYTES)return fetcher(input,init);
  let calls:unknown;try{calls=JSON.parse(body);}catch{return fetcher(input,init);}
  if(!Array.isArray(calls)||calls.length<2)return fetcher(input,init);
  const groups:unknown[][]=[];let group:unknown[]=[];
  for(const call of calls){
   if(group.length&&new TextEncoder().encode(JSON.stringify([...group,call])).length>READ_BATCH_BYTES){groups.push(group);group=[];}
   group.push(call);
  }
  if(group.length)groups.push(group);
  const headers=new Headers(init?.headers??(input instanceof Request?input.headers:undefined));headers.delete('content-length');
  const replies=await Promise.all(groups.map(group=>fetcher(input instanceof Request?input.clone():input,{...init,headers,body:JSON.stringify(group)})));
  const failure=replies.find(r=>!r.ok);if(failure)return failure;
  const values=await Promise.all(replies.map(r=>r.json()));
  if(values.some(v=>!Array.isArray(v)))throw Error('Invalid Base read batch response.');
  return new Response(JSON.stringify(values.flat()),{headers:{'content-type':'application/json','cache-control':'no-store'}});
 }) as typeof fetch;
}

// Session cache of contract runtime code, keyed by address with the block at
// which the code was first seen. Since EIP-6780 (Cancun; on Base from Ecotone,
// 2024-03-14), SELFDESTRUCT removes code only in the transaction that created
// the contract, so non-empty code seen at block B is identical at every later
// block. A request at B or later (or "latest"/"pending") is served from here;
// an earlier block, another tag or another chain always goes to the network.
// Never cached: empty code ("0x"), an EIP-7702 delegation designator (0xef01…,
// which its owner can change), a block before CODE_STABLE_FROM, or an answer
// for any chain other than Base 8453. Callers still compare keccak256(code)
// with their configured hash every time; this only saves the download.
// 12,000,000 is after Base's Ecotone activation (about block 11.79 million at
// two-second blocks from genesis), so EIP-6780 applies to every cached block.
export const CODE_STABLE_FROM=12000000n;
export type CodeCacheEntry={block:bigint;code:`0x${string}`};
export type CodeCache={read:(chainId:number|undefined,address:unknown,block:unknown)=>`0x${string}`|undefined;remember:(chainId:number|undefined,address:unknown,block:unknown,code:unknown)=>void;size:()=>number};
export function createCodeCache(limit=128,entries=new Map<string,CodeCacheEntry>()):CodeCache{
 const quantity=(value:unknown)=>typeof value==='string'&&/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value)?BigInt(value):undefined;
 const account=(value:unknown)=>typeof value==='string'&&/^0x[0-9a-f]{40}$/i.test(value)?value.toLowerCase():undefined;
 return {
  read(chainId,address,block){
   const key=account(address),entry=chainId===8453&&key?entries.get(key):undefined;if(!entry)return undefined;
   if(block==='latest'||block==='pending')return entry.code;
   const at=quantity(block);return at!==undefined&&at>=entry.block?entry.code:undefined;
  },
  remember(chainId,address,block,code){
   const key=account(address),at=quantity(block);
   if(chainId!==8453||!key||at===undefined||at<CODE_STABLE_FROM||typeof code!=='string'||!/^0x(?:[0-9a-f]{2})+$/i.test(code)||/^0xef01/i.test(code))return;
   const prior=entries.get(key);
   // Conflicting answers for one address are never served from the cache.
   if(prior&&prior.code.toLowerCase()!==code.toLowerCase()){entries.delete(key);return;}
   if(prior&&prior.block<=at)return;
   entries.delete(key);entries.set(key,{block:at,code:code as `0x${string}`});
   if(entries.size>limit)entries.delete(entries.keys().next().value!);
  },
  size:()=>entries.size,
 };
}
// One cache for the page session's Base read clients.
export const sessionCodeCache=createCodeCache();

// [Release B, B1] The relay's chain ID, asked once per page session per relay
// URL. Only a successful Base answer (0x2105) is kept; an error or any other
// chain is never stored, so the next check asks the relay again. The relay is
// the fixed same-origin /api/base. Its worker attests chain 8453 inside every
// display read (server/read-rpc-relay.ts relayBaseDisplayRead) and forwards a
// simulation only after its bootstrap verified chain 8453 for that RPC URL
// (server/bootstrap.ts inspectBootstrap; worker/app-api.ts /api/base), so a
// relay that changed chain would fail every read rather than answer for
// another chain. The wallet's own account and network checks are separate and
// still run in every transaction guard.
export const BASE_CHAIN_HEX='0x2105';
export type RelayChainCache={read:(url:string)=>string|undefined;remember:(url:string,chain:unknown)=>void;size:()=>number};
export function createRelayChainCache():RelayChainCache{
 const verified=new Set<string>();
 return {
  read:url=>verified.has(url)?BASE_CHAIN_HEX:undefined,
  remember(url,chain){if(typeof chain==='string'&&chain.toLowerCase()===BASE_CHAIN_HEX)verified.add(url);},
  size:()=>verified.size,
 };
}
export const sessionRelayChain=createRelayChainCache();

// Batch getter and runtime-code reads only. Receipt observation, gas estimation and calls made
// from an account (transaction simulations) retain their direct transport.
// [Release B, B2] Block headers without transactions share a JSON-RPC batch
// when requested together (for example the receipt anchor's latest and
// receipt-block headers), so a pair costs one HTTP request. Blocks with
// transactions (submission recovery) stay on the direct transport.
export function readHttpTransport(url:string,fetcher:typeof fetch=fetch,settings:{codeCache?:CodeCache;relayChain?:RelayChainCache}={}):Transport{
 return options=>{
  const direct=http(url,{timeout:45000,retryCount:0,fetchFn:fetcher})(options);
  const getters=http(url,{timeout:45000,retryCount:0,batch:{batchSize:4,wait:10},fetchFn:createReadHttpFetch(fetcher)})(options);
  const headers=http(url,{timeout:45000,retryCount:0,batch:{batchSize:4,wait:0},fetchFn:createReadHttpFetch(fetcher)})(options);
  const route=(args:any,requestOptions:any)=>args.method==='eth_getCode'||args.method==='eth_call'&&!args.params?.[0]?.from?getters.request(args,requestOptions):args.method==='eth_getBlockByNumber'&&Array.isArray(args.params)&&args.params[1]===false?headers.request(args,requestOptions):direct.request(args,requestOptions);
  const codes=settings.codeCache,chains=settings.relayChain,chainId=options.chain?.id;
  return {...direct,request:(async(args:any,requestOptions:any)=>{
   if(chains&&args.method==='eth_chainId'){
    const known=chains.read(url);if(known!==undefined)return known;
    const answer=await route(args,requestOptions);chains.remember(url,answer);return answer;
   }
   if(!codes||args.method!=='eth_getCode')return route(args,requestOptions);
   const [address,block]=Array.isArray(args.params)?args.params:[],cached=codes.read(chainId,address,block);
   if(cached!==undefined)return cached;
   const code=await route(args,requestOptions);codes.remember(chainId,address,block,code);return code;
  }) as any};
 };
}
