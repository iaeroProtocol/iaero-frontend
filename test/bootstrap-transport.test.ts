import {it,expect,vi} from 'vitest';
import {createAppReadApi} from '../worker/app-api';
import registry from '../config/base.registry.json';

it('verifies every pinned runtime in bounded transport batches and isolates an item failure',async()=>{
 vi.useFakeTimers();
 try{
  const wire:any[][]=[];
  const fetchImpl=vi.fn(async(_input:unknown,init?:RequestInit)=>{
   const body=JSON.parse(String(init?.body)),calls=Array.isArray(body)?body:[body];wire.push(calls);
   return Response.json(Array.isArray(body)?calls.map(reply):reply(body));
  });
  const reply=(call:any)=>{
   let result:any;
   if(call.method==='eth_chainId')result='0x2105';
   else if(call.method==='eth_getBlockByNumber')result={number:'0x64',timestamp:'0x'+Math.floor(Date.now()/1000).toString(16),hash:'0x'+'11'.repeat(32),parentHash:'0x'+'22'.repeat(32),transactions:[],gasLimit:'0x1000000',gasUsed:'0x0',baseFeePerGas:'0x1'};
   else if(call.method==='eth_getCode'&&call.params[0].toLowerCase()!==registry.sweep.aeroUsdcPool.toLowerCase())result='0x6000';
   else return {jsonrpc:'2.0',id:call.id,error:{code:3,message:'Synthetic optional read failure',data:'0x'}};
   return {jsonrpc:'2.0',id:call.id,result};
  };
  const api=createAppReadApi({BASE_READ_RPC_URLS:'["https://base-mainnet.g.alchemy.com/v2/bootstrap-batch-fixture"]'},{fetchImpl:fetchImpl as typeof fetch});
  const pending=api(new Request('https://app.example/api/contracts'));await vi.runAllTimersAsync();
  const response=await pending;expect(response.status).toBe(200);const boot=await response.json() as any;
  const code=wire.flat().filter(call=>call.method==='eth_getCode'),codeBatches=wire.filter(calls=>calls.some(call=>call.method==='eth_getCode'));
  expect(code.length).toBeGreaterThan(20);expect(codeBatches.length).toBeLessThan(code.length);expect(Math.max(...wire.map(calls=>calls.length))).toBeLessThanOrEqual(6);
  expect(code.every(call=>call.params[1]==='0x64')).toBe(true);
  for(const address of Object.values(registry.legacy))expect(code.some(call=>call.params[0].toLowerCase()===address.toLowerCase())).toBe(true);
  expect(boot.contracts.iAERO.deployed).toBe(true);expect(boot.contracts.aeroUsdcPool.deployed).toBe(false);expect(boot.serviceErrors['contract:aeroUsdcPool']).toBeDefined();
  expect(boot.deposit.verified).toBe(false);expect(boot.legacyReady).toBe(false);expect(boot.sweepReady).toBe(false);
 }finally{vi.useRealTimers();}
});


it('keeps same-URL bootstrap batches inside their own request fetch context',async()=>{
 vi.useFakeTimers();
 try{
  const make=()=>{const methods:string[]=[],fetchImpl=vi.fn(async(_input:unknown,init?:RequestInit)=>{
   const body=JSON.parse(String(init?.body)),calls=Array.isArray(body)?body:[body];methods.push(...calls.map((call:any)=>call.method));
   const reply=(call:any)=>{let result:any;if(call.method==='eth_chainId')result='0x2105';else if(call.method==='eth_getBlockByNumber')result={number:'0x64',timestamp:'0x'+Math.floor(Date.now()/1000).toString(16),hash:'0x'+'11'.repeat(32),parentHash:'0x'+'22'.repeat(32),transactions:[],gasLimit:'0x1000000',gasUsed:'0x0',baseFeePerGas:'0x1'};else if(call.method==='eth_getCode')result='0x6000';else return {jsonrpc:'2.0',id:call.id,error:{code:3,message:'Synthetic getter failure',data:'0x'}};return {jsonrpc:'2.0',id:call.id,result};};
   return Response.json(Array.isArray(body)?calls.map(reply):reply(body));
  });return {methods,api:createAppReadApi({BASE_READ_RPC_URLS:'["https://base-mainnet.g.alchemy.com/v2/bootstrap-isolation-fixture"]'},{fetchImpl:fetchImpl as typeof fetch})};};
  const a=make(),b=make(),responses=[a,b].map(f=>f.api(new Request('https://app.example/api/contracts')));await vi.runAllTimersAsync();
  for(const response of await Promise.all(responses))expect(response.status).toBe(200);
  for(const f of [a,b]){expect(f.methods.filter(method=>method==='eth_chainId')).toHaveLength(1);expect(f.methods.filter(method=>method==='eth_getCode').length).toBeGreaterThan(20);}
 }finally{vi.useRealTimers();}
});
