import {expect,it,vi} from 'vitest';
import {createPublicClient,http,parseAbi,decodeFunctionData,encodeFunctionResult,type Address} from 'viem';
import {base} from 'viem/chains';
import {readApprovalChecks,approvalKey} from '../src/live/approval-checks';
import type {BaseClient} from '../src/live/client';
import type {Bootstrap} from '../src/live/types';
import registry from '../config/base.registry.json';
const user='0x1111111111111111111111111111111111111111' as Address,router='0x2222222222222222222222222222222222222222' as Address;
const abi=parseAbi(['function balanceOf(address) view returns(uint256)','function allowance(address,address) view returns(uint256)','function agg0x() view returns(address)','function allowedSelectors(address,bytes4) view returns(bool)','function dustFloor(address) view returns(uint256)']);
const aggregate=parseAbi(['function aggregate3((address target,bool allowFailure,bytes callData)[]) payable returns((bool success,bytes returnData)[])']);
const boot={registry,contracts:{multicall3:{deployed:true}}} as unknown as Bootstrap;
it('checks 70 tokens through actual multicall encoding without exceeding the live 100,000-byte RPC body limit',async()=>{
 const sizes:number[]=[],transport=http('https://rpc.invalid',{retryCount:0,fetchFn:async(_url,init)=>{
  const body=String(init?.body??'');sizes.push(new TextEncoder().encode(body).length);
  if(sizes.at(-1)!>100000)return Response.json({error:'Request too large.'},{status:413});
  const rpc=JSON.parse(body),decoded=decodeFunctionData({abi:aggregate,data:rpc.params[0].data});
  const results=decoded.args![0].map(call=>{const d=decodeFunctionData({abi,data:call.callData}),result=d.functionName==='agg0x'?router:d.functionName==='allowedSelectors'?true:d.functionName==='dustFloor'?0n:20n;return {success:true,returnData:encodeFunctionResult({abi,functionName:d.functionName,result:result as any})};});
  return Response.json({jsonrpc:'2.0',id:rpc.id,result:encodeFunctionResult({abi:aggregate,functionName:'aggregate3',result:results})});
 }});
 const real=createPublicClient({chain:base,transport}),client={...real,getBlock:async()=>({number:123n})} as unknown as BaseClient;
 const rows=Array.from({length:70},(_,i)=>({token:('0x'+(100000+i).toString(16).padStart(40,'0')) as Address,spender:registry.sweep.swapper as Address,policy:{router,selector:'0x12345678' as const,amount:10n}}));
 const checks=await readApprovalChecks(client,boot,user,rows);
 expect(checks.size).toBe(70);expect([...checks.values()].every(c=>c.balance===20n&&c.allowance===20n&&!c.error)).toBe(true);expect(sizes.length).toBeGreaterThan(1);expect(Math.max(...sizes)).toBeLessThanOrEqual(100000);
});
it.each([undefined,false])('distinguishes an unavailable policy read from a confirmed denial (%s)',async allowed=>{
 const row={token:user,spender:registry.sweep.swapper as Address,policy:{router,selector:'0x12345678' as const,amount:10n}};
 const client={getBlock:async()=>({number:123n}),multicall:vi.fn(async()=>[{status:'success',result:20n},{status:'success',result:20n},{status:'success',result:router},allowed===undefined?{status:'failure'}:{status:'success',result:allowed},{status:'success',result:0n}])} as unknown as BaseClient;
 const check=(await readApprovalChecks(client,boot,user,[row])).get(approvalKey(row.token,row.spender));
 expect(check?.error).toContain(allowed===undefined?'could not be read':'does not permit');
});
