import {expect,it,vi} from 'vitest';
import {needsContractVerification,relayBaseDisplayRead} from '../server/read-rpc-relay';
import {createAppReadApi} from '../worker/app-api';
import registry from '../config/base.registry.json';
const call=(method='eth_blockNumber',id:number|string=7,params:unknown[]=[])=>({jsonrpc:'2.0',id,method,params});
const signal=()=>new AbortController().signal;
function fixture(edit?:(replies:any[],calls:any[])=>unknown){
 const fetcher=vi.fn(async(_url:unknown,init?:RequestInit)=>{
  const calls=JSON.parse(String(init?.body)),replies=calls.map((c:any,i:number)=>({jsonrpc:'2.0',id:c.id,result:i===0?'0x2105':'0x123'}));
  return Response.json(edit?edit(replies,calls):replies);
 });
 return {fetcher,relay:(value:unknown)=>relayBaseDisplayRead(fetcher as typeof fetch,'https://private.example/credential',JSON.stringify(value),signal())};
}
it('attests Base and forwards a display read in one provider round trip',async()=>{
 const f=fixture();expect(await f.relay(call())).toEqual({jsonrpc:'2.0',id:7,result:'0x123'});expect(f.fetcher).toHaveBeenCalledTimes(1);
 const [,init]=f.fetcher.mock.calls[0];expect(init?.redirect).toBe('manual');expect(JSON.parse(String(init?.body))).toHaveLength(2);expect(init?.signal).toBeInstanceOf(AbortSignal);
});
it('matches the internal proof by ID when the upstream batch is reordered',async()=>{
 const f=fixture(rows=>rows.reverse()),reply=await f.relay([call(),call('eth_getBalance','balance')]);expect(reply).toEqual([{jsonrpc:'2.0',id:'balance',result:'0x123'},{jsonrpc:'2.0',id:7,result:'0x123'}]);
 expect(JSON.stringify(reply)).not.toContain('iaero-chain:');
});
it('preserves numeric, string and null public IDs without exposing the internal proof',async()=>{
 const f=fixture(),calls=[call('eth_blockNumber',0),call('eth_getBalance','0'),{...call(),id:null}];expect((await f.relay(calls) as any[]).map(r=>r.id)).toEqual([0,'0',null]);
});
it('scrubs a reverted getter but keeps its code and hex revert data',async()=>{
 const f=fixture(rows=>[rows[0],{jsonrpc:'2.0',id:7,error:{code:3,message:'private endpoint credential',data:'0x12345678'}}]),reply=await f.relay(call('eth_call'));
 expect(reply).toEqual({jsonrpc:'2.0',id:7,error:{code:3,message:'Base read or simulation failed.',data:'0x12345678'}});
});
it.each(['0x1','0xa4b1',undefined,null,8453])('refuses an incorrect or missing Base chain result (%s)',async result=>{
 const f=fixture(rows=>[{...rows[0],result},rows[1]]);await expect(f.relay(call())).rejects.toThrow('Base');
});
it.each(['missing','duplicate','error','object','missing-read'])('fails closed on malformed upstream proof/responses (%s)',async kind=>{
 const f=fixture(rows=>kind==='missing'?[rows[1]]:kind==='duplicate'?[rows[0],...rows]:kind==='error'?[{...rows[0],error:{code:-1}},rows[1]]:kind==='object'?rows[1]:[rows[0]]);
 await expect(f.relay(call())).rejects.toThrow('Base');
});
it('does not follow redirects or return a rejected upstream body',async()=>{
 const fetcher=vi.fn(async()=>Response.json({private:'credential'},{status:302,headers:{location:'https://foreign.example'}}));
 await expect(relayBaseDisplayRead(fetcher as typeof fetch,'https://private.example',JSON.stringify(call()),signal())).rejects.toThrow('Base unavailable');expect(fetcher).toHaveBeenCalledTimes(1);
});
it.each(['eth_estimateGas','eth_simulateV1'])('retains contract verification for %s',method=>expect(needsContractVerification(JSON.stringify(call(method)))).toBe(true));
it('retains contract verification for account simulations, including mixed batches',()=>{
 expect(needsContractVerification(JSON.stringify(call('eth_call',7,[{from:'0x1111111111111111111111111111111111111111'}])))).toBe(true);
 expect(needsContractVerification(JSON.stringify([call(),call('eth_estimateGas')]))).toBe(true);
 expect(needsContractVerification(JSON.stringify(call('eth_call',7,[{from:null}])))).toBe(true);
});
it.each(['eth_getTransactionReceipt','eth_getBlockByNumber','eth_getCode','eth_chainId'])('does not gate ordinary %s on unrelated contract statuses',method=>expect(needsContractVerification(JSON.stringify(call(method)))).toBe(false));

it('allows only plain getter calls through the display path, preserving simulation gates for overrides and transaction options',()=>{
 const getter=call('eth_call',7,[{to:'0x1111111111111111111111111111111111111111',data:'0x70a08231'},'latest']);
 expect(needsContractVerification(JSON.stringify(getter))).toBe(false);
 expect(needsContractVerification(JSON.stringify({...getter,params:[...getter.params,{}]}))).toBe(true);
 for(const key of ['gas','value','gasPrice','accessList'])expect(needsContractVerification(JSON.stringify({...getter,params:[{...getter.params[0] as object,[key]:'0x0'},'latest']}))).toBe(true);
});
const env={BASE_READ_RPC_URLS:'["https://base-mainnet.g.alchemy.com/v2/relay-held-bootstrap-fixture"]'};
// [AUDIT 2026-11-17 B-M1] A gas estimate must name a target the site uses (here the reviewed swapper).
const gasEstimate=call('eth_estimateGas',7,[{to:registry.sweep.swapper,data:'0x12345678'}]);
const req=(value:unknown)=>new Request('https://app.example/api/base',{method:'POST',body:JSON.stringify(value)});
it('serves fresh display reads while the full bootstrap is still in progress',async()=>{
 let release!:(v:unknown)=>void;const held=new Promise(r=>release=r),inspect=vi.fn(()=>held),f=fixture(),api=createAppReadApi(env,{inspect,fetchImpl:f.fetcher as typeof fetch});
 const full=api(new Request('https://app.example/api/contracts'));
 try{const display=await api(req(call()));expect(display.status).toBe(200);expect((await display.json() as any).result).toBe('0x123');expect(inspect).toHaveBeenCalledTimes(1);}
 finally{release({snapshot:{independentProviders:1},serviceErrors:{}});await full;}
});
it('keeps simulations behind the full bootstrap, while display reads remain responsive',async()=>{
 let release!:(v:unknown)=>void,simulationStarted=false;const held=new Promise(r=>release=r),f=fixture(),inspect=vi.fn(()=>held);
 const fetchImpl=vi.fn(async(url:unknown,init?:RequestInit)=>{const value=JSON.parse(String(init?.body));if(!Array.isArray(value)){simulationStarted=true;return Response.json({jsonrpc:'2.0',id:7,result:'0x123'});}return f.fetcher(url,init);});
 const api=createAppReadApi(env,{inspect,fetchImpl:fetchImpl as typeof fetch}),simulation=api(req(gasEstimate));
 try{expect((await api(req(call()))).status).toBe(200);expect(simulationStarted).toBe(false);}
 finally{release({snapshot:{independentProviders:1},serviceErrors:{}});}
 expect((await simulation).status).toBe(200);expect(simulationStarted).toBe(true);
});
it('keeps RPC reads available if optional/full contract inspection fails without treating it as a successful proof',async()=>{
 const f=fixture(),api=createAppReadApi(env,{inspect:async()=>{throw Error('private inspection failed');},fetchImpl:f.fetcher as typeof fetch});
 expect((await api(new Request('https://app.example/api/contracts'))).status).toBe(503);
 expect((await api(req(call()))).status).toBe(200);
 expect((await api(req(gasEstimate))).status).toBe(503);
});
