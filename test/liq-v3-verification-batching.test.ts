import {describe,expect,it,vi} from 'vitest';
import {getAddress} from 'viem';
import runtime from './fixtures/liq-v3-runtime.json';
import aggregateRuntime from './fixtures/base-multicall3-runtime.json';
import {verifyLiqCore,verifyLiqDeployment,type LiqDeployment} from '../src/protocol/liq-v3-deployment';
import {executeLiqV3} from '../src/live/liq-v3';

const d=runtime.deployment as LiqDeployment,user=getAddress('0x'+'11'.repeat(20)),zero='0x'+'00'.repeat(20),wrong='0x'+'22'.repeat(20);
function fixture(){
 const block={number:100n,hash:'0x'+'cc'.repeat(32),timestamp:BigInt(Math.floor(Date.now()/1000))};
 const read=vi.fn(async({address,functionName:fn}:any)=>{
  const values:Record<string,unknown>={stakingToken:d.LIQ,rewardToken:d.USDC,LOCK_PERIOD:604800n,owner:d.owner,pendingOwner:zero,staking:d.core,USDC:d.USDC,WETH:d.WETH,swapPolicy:d.policy,retiredReserve:d.owner,liqReserve:d.owner,treasury:d.owner,converter:d.converter,harvester:d.harvester,treasuryDistributor:d.router,bootstrap:false,requireOracle:true,allowed:true,allowedFunders:true,rewardNotifiers:true,keepers:true,paused:false,balanceOf:100n*10n**18n,allowance:0n,unlockTime:0n};
  if(!(fn in values))throw Error('Unexpected getter '+fn);
  return values[fn];
 });
 const client:any={getChainId:vi.fn(async()=>8453),getBlock:vi.fn(async()=>block),getBytecode:vi.fn(async({address}:any)=>address.toLowerCase()===aggregateRuntime.address.toLowerCase()?aggregateRuntime.code:(runtime.codes as Record<string,string>)[address.toLowerCase()]??'0x'),readContract:read};
 client.multicall=vi.fn(async(options:any)=>Promise.all(options.contracts.map((call:any)=>read({...call,blockNumber:options.blockNumber}))));
 const send=vi.fn(async(_to:unknown,_abi:unknown,_fn:string,_args:readonly unknown[]=[])=>('0x'+'ab'.repeat(32)) as `0x${string}`);
 const context={client,state:{address:user,chainId:8453}} as any;
 return {client,read,send,context,block};
}
const action=(kind='liqV3Stake')=>({kind,amount:10n**18n,liqDeployment:d}) as any;
describe('LIQ getter aggregation preserves fresh transaction checks',()=>{
 it('uses two strict, pinned getter aggregates while retaining every runtime check',async()=>{
  const f=fixture();await verifyLiqDeployment(f.client,d,user);
  expect(f.client.multicall).toHaveBeenCalledTimes(2);
  for(const [request] of f.client.multicall.mock.calls){expect(request).toMatchObject({blockNumber:100n,multicallAddress:aggregateRuntime.address,allowFailure:false,batchSize:2048});}
  expect(f.client.multicall.mock.calls[1][0].contracts.some((c:any)=>c.functionName==='keepers'&&c.args[0]===user)).toBe(true);
  for(const [request] of f.client.getBytecode.mock.calls)expect(request.blockNumber).toBe(100n);
  expect(new Set(f.client.getBytecode.mock.calls.map(([r]:any)=>r.address.toLowerCase())).size).toBe(10);
  for(const [request] of f.read.mock.calls)expect(request.blockNumber).toBe(100n);
  expect(f.client.getBlock).toHaveBeenCalledTimes(3);
 });
 it.each(['staking','USDC','allowed','owner','pendingOwner','requireOracle','treasuryDistributor','rewardNotifiers'])('still refuses a bad %s result before any wallet request',async(fn)=>{
  const f=fixture(),base=f.read.getMockImplementation()!;
  f.read.mockImplementation(async r=>r.functionName===fn?(fn==='allowed'||fn==='requireOracle'||fn==='rewardNotifiers'?false:wrong):base(r));
  await expect(executeLiqV3(f.context,action(),f.send)).rejects.toThrow();expect(f.send).not.toHaveBeenCalled();
 });
 it.each(['unavailable','unexpected-runtime','incomplete'])('falls back to independently checked direct getters if aggregation is %s',async(mode)=>{
  const f=fixture();
  if(mode==='unavailable')f.client.multicall.mockRejectedValue(Error('Aggregation unavailable'));
  if(mode==='incomplete')f.client.multicall.mockResolvedValue([]);
  if(mode==='unexpected-runtime'){const original=f.client.getBytecode.getMockImplementation();f.client.getBytecode.mockImplementation((r:any)=>r.address.toLowerCase()===aggregateRuntime.address.toLowerCase()?'0x6000':original(r));}
  await expect(verifyLiqDeployment(f.client,d)).resolves.toMatchObject({stakingPaused:false,converterPaused:false});
  expect(f.read.mock.calls.some(([r])=>r.functionName==='rewardNotifiers')).toBe(true);
 });
 it('keeps fallback principal exits independent of converter and USDC reads',async()=>{
  const f=fixture(),original=f.client.getBytecode.getMockImplementation();f.client.multicall.mockRejectedValue(Error('Unavailable'));
  f.client.getBytecode.mockImplementation((r:any)=>r.address.toLowerCase()===d.converter.toLowerCase()?Promise.reject(Error('Converter unavailable')):original(r));
  await executeLiqV3(f.context,action('liqV3Withdraw'),f.send);
  expect(f.send).toHaveBeenCalledWith(d.core,expect.anything(),'withdraw',[10n**18n]);
  expect(f.read.mock.calls.some(([r])=>['earned','treasuryDistributor','USDC'].includes(r.functionName))).toBe(false);
 });
 it('still refuses a changed core runtime when the aggregate answers correctly',async()=>{
  const f=fixture(),original=f.client.getBytecode.getMockImplementation();f.client.getBytecode.mockImplementation((r:any)=>r.address.toLowerCase()===d.core.toLowerCase()?'0x6000':original(r));
  await expect(executeLiqV3(f.context,action(),f.send)).rejects.toThrow('runtime');expect(f.send).not.toHaveBeenCalled();
 });
 it('does not accept roles from a block that reorganises after the aggregate',async()=>{
  const f=fixture();let count=0;f.client.getBlock.mockImplementation(async()=>({...f.block,hash:++count>=3?'0x'+'dd'.repeat(32):f.block.hash}));
  await expect(executeLiqV3(f.context,action(),f.send)).rejects.toThrow('snapshot changed');expect(f.send).not.toHaveBeenCalled();
 });
 it('rechecks the current roles after approval instead of reusing its first proof',async()=>{
  const f=fixture(),base=f.read.getMockImplementation()!;let approved=false;
  f.send.mockImplementation(async()=>{approved=true;return ('0x'+'ab'.repeat(32)) as `0x${string}`;});
  f.read.mockImplementation(async r=>approved&&r.functionName==='treasuryDistributor'?wrong:base(r));
  await expect(executeLiqV3(f.context,action(),f.send)).rejects.toThrow('funding path');
  expect(f.send.mock.calls.map(call=>call[2])).toEqual(['approve']);
 });
 it('retains a valid core proof without requiring a Multicall-capable client',async()=>{
  const f=fixture();delete f.client.multicall;await expect(verifyLiqCore(f.client,d)).resolves.toMatchObject({number:100n});
 });
});
