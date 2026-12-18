import {it,expect,vi} from 'vitest';
import {createPublicClient,http} from 'viem';
import {createReadHttpFetch,READ_BATCH_BYTES,readHttpTransport} from '../src/live/read-http-fetch';
it('coalesces concurrent read calls while preserving JSON-RPC IDs and results',async()=>{
 const batches:any[]=[];const fetcher=vi.fn(async(_u:any,init:any)=>{const calls=JSON.parse(init.body);batches.push(calls);return Response.json(calls.map((c:any)=>({jsonrpc:'2.0',id:c.id,result:c.method==='eth_chainId'?'0x2105':'0x123'})));});
 const client=createPublicClient({transport:http('http://localhost/api/base',{retryCount:0,batch:{batchSize:4,wait:10},fetchFn:createReadHttpFetch(fetcher as typeof fetch)})});
 const result=await Promise.all([client.request({method:'eth_chainId'}),client.request({method:'eth_blockNumber'})]);
 expect(result).toEqual(['0x2105','0x123']);expect(fetcher).toHaveBeenCalledTimes(1);expect(batches[0]).toHaveLength(2);
});
it('splits large read batches by bytes and retains all real results',async()=>{
 const bodies:string[]=[];const fetcher=vi.fn(async(_u:any,init:any)=>{bodies.push(init.body);return Response.json(JSON.parse(init.body).map((c:any)=>({jsonrpc:'2.0',id:c.id,result:c.id})));});
 const body=JSON.stringify([1,2,3,4].map(id=>({jsonrpc:'2.0',id,method:'eth_call',params:[{data:'0x'+'a'.repeat(30000)},'latest']})));
 const r=await createReadHttpFetch(fetcher as typeof fetch)('http://localhost/api/base',{method:'POST',body});
 expect(bodies.length).toBe(2);expect(bodies.every(b=>new TextEncoder().encode(b).length<=READ_BATCH_BYTES)).toBe(true);expect((await r.json()).map((x:any)=>x.id)).toEqual([1,2,3,4]);
});
it('preserves a failed sub-batch instead of inventing successful or zero results',async()=>{
 const fetcher=vi.fn(async()=>new Response('unavailable',{status:503}));
 const body=JSON.stringify([1,2].map(id=>({id,method:'eth_call',params:[{data:'a'.repeat(50000)}]})));
 const r=await createReadHttpFetch(fetcher as typeof fetch)('http://localhost/api/base',{method:'POST',body});expect(r.status).toBe(503);expect(await r.text()).toBe('unavailable');
});
it('retains cancellation for every split read request',async()=>{
 const controller=new AbortController();controller.abort();const signals:any[]=[];
 const fetcher=vi.fn(async(_u:any,init:any)=>{signals.push(init.signal);throw new DOMException('cancelled','AbortError');});
 const body=JSON.stringify([1,2].map(id=>({id,method:'eth_call',params:[{data:'a'.repeat(50000)}]})));
 await expect(createReadHttpFetch(fetcher as typeof fetch)('http://localhost/api/base',{method:'POST',body,signal:controller.signal})).rejects.toThrow('cancelled');expect(signals.every(s=>s===controller.signal)).toBe(true);
});

it('keeps receipts and account simulations direct while batching getter reads',async()=>{
 const bodies:any[]=[];const fetcher=vi.fn(async(_u:any,init:any)=>{const body=JSON.parse(init.body);bodies.push(body);const result=(c:any)=>({jsonrpc:'2.0',id:c.id,result:c.method==='eth_getTransactionReceipt'?null:'0x'});return Response.json(Array.isArray(body)?body.map(result):result(body));});
 const client=createPublicClient({transport:readHttpTransport('http://localhost/api/base',fetcher as typeof fetch)});
 const getter=client.request({method:'eth_call',params:[{to:'0x1111111111111111111111111111111111111111',data:'0x'},'latest']});
 await client.request({method:'eth_getTransactionReceipt',params:['0x'+'11'.repeat(32) as `0x${string}`]});
 await client.request({method:'eth_call',params:[{from:'0x1111111111111111111111111111111111111111',to:'0x1111111111111111111111111111111111111111',data:'0x'},'latest']});
 await getter;expect(bodies[0].method).toBe('eth_getTransactionReceipt');expect(bodies[1].params[0].from).toBeTruthy();expect(Array.isArray(bodies.at(-1))).toBe(true);
});
it('batches runtime checks with exact IDs and block tags without batching account simulations',async()=>{
 const bodies:any[]=[],fetcher=vi.fn(async(_u:any,init:any)=>{const body=JSON.parse(init.body);bodies.push(body);const reply=(c:any)=>({jsonrpc:'2.0',id:c.id,result:c.method==='eth_getCode'?c.params[0].endsWith('1')?'0x6001':'0x6002':'0x'});return Response.json(Array.isArray(body)?body.map(reply).reverse():reply(body));});
 const client=createPublicClient({transport:readHttpTransport('http://localhost/api/base',fetcher as typeof fetch)}),a='0x1111111111111111111111111111111111111111',b='0x2222222222222222222222222222222222222222';
 const result=await Promise.all([client.request({method:'eth_getCode',params:[a,'0x7b']}),client.request({method:'eth_getCode',params:[b,'0x7b']})]);
 expect(result).toEqual(['0x6001','0x6002']);expect(bodies).toHaveLength(1);expect(bodies[0].every((r:any)=>r.params[1]==='0x7b')).toBe(true);
 await client.request({method:'eth_call',params:[{from:a,to:b,data:'0x'},'0x7b']});expect(Array.isArray(bodies[1])).toBe(false);
});
