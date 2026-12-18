import {describe,expect,it,vi} from 'vitest';
import {keccak256,type Address,type Hex} from 'viem';
import {readFileSync} from 'node:fs';
import runtime from './fixtures/liq-v3-runtime.json';
import v4Runtime from './fixtures/liq-v4-runtime.json';
import aggregateRuntime from './fixtures/base-multicall3-runtime.json';
import {REVIEWED_LIQ_BINDING,REVIEWED_LIQ_V4_BINDING,parseLiqDeployment,verifyLiqCore,verifyLiqDeployment,type LiqDeployment,type LiqV4Deployment} from '../src/protocol/liq-v3-deployment';
import {readLiqV3} from '../src/live/liq-v3';

const old=runtime.deployment as LiqDeployment;
const address=(n:number)=>('0x'+n.toString(16).padStart(40,'0')) as Address;
const user=address(9003),zero=address(0);
// Exact runtimes from the reviewed native pair proof, with synthetic activated
// getter state. This fixture does not assert production deployment/activation.
const v4=v4Runtime.deployment as LiqV4Deployment;
function fixture(d:LiqDeployment=old){
 const block={number:100n,hash:'0x'+'cc'.repeat(32),timestamp:BigInt(Math.floor(Date.now()/1000))};
 const read=vi.fn(async({functionName:fn}:any)=>{
  const values:Record<string,unknown>={stakingToken:d.LIQ,rewardToken:d.USDC,LOCK_PERIOD:604800n,owner:d.owner,pendingOwner:zero,staking:d.core,USDC:d.USDC,WETH:d.WETH,swapPolicy:d.policy,retiredReserve:d.owner,liqReserve:d.owner,treasury:d.owner,converter:d.converter,harvester:d.harvester,treasuryDistributor:d.router,bootstrap:false,requireOracle:d.version===3,allowed:true,allowedFunders:true,rewardNotifiers:true,keepers:true,paused:false,balanceOf:100n*10n**18n,totalStaked:1000n*10n**18n,earned:3_000_000n,unlockTime:0n};
  if(!(fn in values))throw Error('Unexpected getter '+fn);return values[fn];
 });
 const client:any={getChainId:vi.fn(async()=>8453),getBlock:vi.fn(async()=>block),getBytecode:vi.fn(async({address}:any)=>{
  const at=address.toLowerCase();
  if(at===aggregateRuntime.address.toLowerCase())return aggregateRuntime.code;
  if(d.version===4&&(v4Runtime.codes as Record<string,string>)[at])return (v4Runtime.codes as Record<string,string>)[at];
  return (runtime.codes as Record<string,string>)[at]??'0x';
 }),readContract:read};
 client.multicall=vi.fn(async(options:any)=>Promise.all(options.contracts.map((call:any)=>read({...call,blockNumber:options.blockNumber}))));
 return {client,read,block};
}

describe('reviewed dual LIQ metadata without changing the active deployment',()=>{
 it('retains the exact V3 identity and accepts active public metadata only from a reviewed literal',()=>{
  const active=JSON.parse(readFileSync(new URL('../public/liq-v3-config.json',import.meta.url),'utf8'));
  const expected=active.deployment.version===3?REVIEWED_LIQ_BINDING:REVIEWED_LIQ_V4_BINDING;
  expect(expected).not.toBeNull();
  expect(parseLiqDeployment(active.deployment)).toMatchObject({version:expected!.version,converter:expected!.converter,router:expected!.router});
  expect(active.deployment.core).toBe(REVIEWED_LIQ_BINDING.core);
 });
 it('accepts the reviewed native-pair V4 metadata and refuses unknown/malformed source,addresses and hashes',()=>{
  expect(parseLiqDeployment(v4)).toEqual(REVIEWED_LIQ_V4_BINDING);
  for(const change of [{sourceSHA256:'0'.repeat(64)},{converter:address(9004)},{version:5},{codeHashes:{...v4.codeHashes,converter:'0x'+'00'.repeat(32)}}])expect(()=>parseLiqDeployment({...v4,...change})).toThrow();
  expect(()=>parseLiqDeployment({...REVIEWED_LIQ_BINDING,version:4,enabled:true})).toThrow();
  expect(parseLiqDeployment({...v4,enabled:false})).toBeNull();
  expect(v4.codeHashes.converter).toBe(keccak256(v4Runtime.codes[v4.converter as keyof typeof v4Runtime.codes] as Hex));
 });
 it('V4 full verification keeps Release B two getter aggregates,10 runtime identities and3 header reads',async()=>{
  const f=fixture(v4);await verifyLiqDeployment(f.client,v4,user);
  expect(f.client.multicall).toHaveBeenCalledTimes(2);expect(f.client.getBlock).toHaveBeenCalledTimes(3);
  expect(new Set(f.client.getBytecode.mock.calls.map(([r]:any)=>r.address.toLowerCase())).size).toBe(10);
  for(const [request] of f.client.multicall.mock.calls)expect(request).toMatchObject({blockNumber:100n,multicallAddress:aggregateRuntime.address,allowFailure:false,batchSize:2048});
  for(const [request] of f.read.mock.calls)expect(request.blockNumber).toBe(100n);
 });
 it.each([old,v4])('requires the exact version-specific oracle policy for version$version',async(d)=>{
  const f=fixture(d),read=f.read.getMockImplementation()!;
  f.read.mockImplementation(async r=>r.functionName==='requireOracle'?d.version!==3:read(r));
  await expect(verifyLiqDeployment(f.client,d)).rejects.toThrow('funding path');
 });
 it.each(['treasuryDistributor','allowedFunders','rewardNotifiers','pendingOwner'])('V4 still refuses a mismatching %s binding',async(fn)=>{
  const f=fixture(v4),read=f.read.getMockImplementation()!;
  f.read.mockImplementation(async r=>r.functionName===fn?(['allowedFunders','rewardNotifiers'].includes(fn)?false:address(9004)):read(r));
  await expect(verifyLiqDeployment(f.client,v4)).rejects.toThrow();
 });
 it('same-core V4 principal and earned-USDC reads survive converter,router and token-runtime outages',async()=>{
  const f=fixture(v4),get=f.client.getBytecode.getMockImplementation()!;
  f.client.getBytecode.mockImplementation((r:any)=>[v4.converter,v4.router,v4.USDC].some(a=>a.toLowerCase()===r.address.toLowerCase())?Promise.reject(Error('Funding backend unavailable')):get(r));
  await expect(readLiqV3(f.client,v4,user)).resolves.toMatchObject({balance:100n*10n**18n,earned:3_000_000n,stakeReady:true});
  expect(f.read.mock.calls.some(([r])=>['treasuryDistributor','requireOracle','allowedFunders'].includes(r.functionName))).toBe(false);
  expect(f.client.getBytecode.mock.calls.some(([r]:any)=>[v4.converter,v4.router,v4.USDC].some(a=>a.toLowerCase()===r.address.toLowerCase()))).toBe(false);
 });
 it('retains direct core checks if Multicall is unavailable and still rejects a core reorg',async()=>{
  const f=fixture(v4);f.client.multicall.mockRejectedValue(Error('Multicall unavailable'));
  await expect(verifyLiqCore(f.client,v4)).resolves.toMatchObject({number:100n});
  let calls=0;f.client.getBlock.mockImplementation(async()=>({...f.block,hash:++calls>1?'0x'+'dd'.repeat(32):f.block.hash}));
  await expect(verifyLiqCore(f.client,v4)).rejects.toThrow('snapshot changed');
 });
});
