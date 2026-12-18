// Simulation and gas-estimate targets for the read relay (website audit 17 Nov 2026, B-M1).
//
// /api/base forwards eth_simulateV1 and eth_estimateGas on the owner's paid
// provider. They are kept to what the site itself sends:
// - any call to a contract or token named in the site's configuration (the
//   registry, deposit, xiAERO, aXiAERO, LIQ v3 and legacy LIQ configurations,
//   derived below by walking the JSON, never typed by hand);
// - to any other address, only a plain value transfer (no calldata: Rift
//   deposit addresses) or the ERC-20 calls the site simulates on tokens a
//   wallet holds: approve (sweep approvals for a scanned or added token),
//   transfer and balanceOf (Rift's fee-on-transfer probe, payment-io.ts);
// - no contract creation, no state or block overrides, one simulated block of
//   at most MAX_SIMULATION_CALLS calls.
// Ordinary eth_call reads keep any target (token metadata of any wallet token)
// but may not carry state or block overrides, which the site never sends.
import registry from '../config/base.registry.json' with {type:'json'};
import deployment from '../config/saero.deployment.json' with {type:'json'};
import deposit from '../config/aero-deposit.json' with {type:'json'};
import axiaero from '../config/axiaero-display.json' with {type:'json'};
import legacyHistory from '../config/legacy-history.json' with {type:'json'};
import retiredLiq from '../config/legacy-liq-retired-tokens.json' with {type:'json'};
import xiaero from '../public/xiaero-config.json' with {type:'json'};
import liqV3 from '../public/liq-v3-config.json' with {type:'json'};
import legacyLiq from '../public/legacy-liq-preservation.json' with {type:'json'};

// [AUDIT B-M1] src/live/sweep.ts simulates at most SWEEP_BATCH_LIMIT (10)
// swaps, each with up to two approvals, plus the swap call: 21 calls in one
// block. Rift's probe uses 3. 32 keeps headroom; the site never uses 2 blocks.
export const MAX_SIMULATION_BLOCKS=1,MAX_SIMULATION_CALLS=32;
const ADDRESS=/^0x[0-9a-fA-F]{40}$/;
function addresses(value:unknown,into:Set<string>){
 if(typeof value==='string'){if(ADDRESS.test(value))into.add(value.toLowerCase());}
 else if(Array.isArray(value))for(const item of value)addresses(item,into);
 else if(value&&typeof value==='object')for(const item of Object.values(value))addresses(item,into);
 return into;
}
const EXCLUDED_SIMULATION_TARGETS=new Set([
 '0x0000000000000000000000000000000000000000',
 String(registry.sweep.multicall3).toLowerCase(),
]);
export const SIMULATION_TARGETS:ReadonlySet<string>=new Set(
 [...addresses([registry,deployment,deposit,axiaero,legacyHistory,retiredLiq,xiaero,liqV3,{distributor:legacyLiq.distributor}],new Set())]
  .filter(addr=>!EXCLUDED_SIMULATION_TARGETS.has(addr))
);
export const MAX_CALLDATA_HEX_CHARS=131_074; // 64 KiB + '0x'
export const MAX_FEE_HISTORY_BLOCKS=32;
// approve(address,uint256), transfer(address,uint256), balanceOf(address)
export const ANY_TOKEN_SELECTORS:ReadonlySet<string>=new Set(['0x095ea7b3','0xa9059cbb','0x70a08231']);
const fail=():never=>{throw Error('Only the site\'s own Base reads and simulations are supported.');};
const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const absent=(value:unknown)=>value===undefined||value===null||plain(value)&&!Object.keys(value).length;
function callData(call:Record<string,unknown>){
 const data=call.data??call.input??'0x';
 if(call.data!==undefined&&call.input!==undefined&&call.data!==call.input)fail();
 if(typeof data!=='string'||data.length>MAX_CALLDATA_HEX_CHARS||!/^0x(?:[0-9a-fA-F]{2})*$/.test(data))fail();
 return (data as string).toLowerCase();
}
function checkTarget(call:unknown){
 if(!plain(call)||typeof call.to!=='string'||!ADDRESS.test(call.to))fail();
 const target=(call as {to:string}).to.toLowerCase(),data=callData(call as Record<string,unknown>);
 if(BigInt(target)===0n){if(data==='0x')return;fail();}
 if(SIMULATION_TARGETS.has(target)||data==='0x'||ANY_TOKEN_SELECTORS.has(data.slice(0,10)))return;
 fail();
}
// Throws unless every call in the (already method-checked) request fits the rules above.
export function checkReadTargets(calls:readonly any[]){
 let fullTxBlocks=0;
 for(const call of calls){
  const params:unknown[]=call.params??[];
  if(call.method==='eth_getBlockByNumber'||call.method==='eth_getBlockByHash'){
   if(params[1]===true&&++fullTxBlocks>1)fail();
   continue;
  }
  if(call.method==='eth_feeHistory'){
   const raw=params[0];
   const count=typeof raw==='number'?raw:typeof raw==='string'&&/^(?:0x[\da-f]+|\d+)$/i.test(raw)?Number(BigInt(raw)):NaN;
   if(!Number.isInteger(count)||count<1||count>MAX_FEE_HISTORY_BLOCKS)fail();
   continue;
  }
  if(call.method==='eth_call'){
   if(params.length<1||params.slice(2).some(v=>!absent(v)))fail();
   const tx=params[0];
   if(!plain(tx))return fail();
   if(typeof tx.to!=='string'||!ADDRESS.test(tx.to)||BigInt(tx.to)===0n)return fail();
   callData(tx);
   continue;
  }
  if(call.method==='eth_estimateGas'){if(params.length<1||params.slice(2).some(v=>!absent(v)))fail();checkTarget(params[0]);continue;}
  if(call.method!=='eth_simulateV1')continue;
  const [options,...rest]=params;
  if(!plain(options)||rest.length>1||Object.keys(options).some(k=>!['blockStateCalls','validation','traceTransfers','returnFullTransactions'].includes(k)))fail();
  const o=options as Record<string,unknown>,blocks=o.blockStateCalls;
  if(o.returnFullTransactions!==undefined&&o.returnFullTransactions!==false||o.traceTransfers!==undefined&&o.traceTransfers!==false||o.validation!==undefined&&typeof o.validation!=='boolean')fail();
  if(!Array.isArray(blocks)||blocks.length<1||blocks.length>MAX_SIMULATION_BLOCKS)fail();
  let count=0;
  for(const block of blocks as unknown[]){
   if(!plain(block)||Object.keys(block).some(k=>k!=='calls'&&!(k==='blockOverrides'||k==='stateOverrides'))||!absent(block.blockOverrides)||!absent(block.stateOverrides)||!Array.isArray(block.calls))fail();
   for(const inner of (block as {calls:unknown[]}).calls){if(++count>MAX_SIMULATION_CALLS)fail();checkTarget(inner);}
  }
  if(!count)fail();
 }
}
