import registry from '../../config/base.registry.json';
import {parseReviewedXiDeployment} from './xiaero-client';
import {parseLiqDeployment} from '../protocol/liq-v3-deployment';
import type {CurrentPositionConfig} from './current-positions-read';
const same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase();
export async function fetchCurrentPositionConfig(fetcher:typeof fetch=fetch):Promise<CurrentPositionConfig>{
 const result:CurrentPositionConfig={};
 const load=async(path:string)=>{const response=await fetcher(path,{cache:'no-store',signal:AbortSignal.timeout(10000)});if(!response.ok)throw Error('Configuration unavailable');const value=await response.json();return value.deployment??value;};
 await Promise.all([
  load('/xiaero-config.json').then(value=>{const d=parseReviewedXiDeployment(value);if(d&&(!same(d.iAERO,registry.legacy.iAERO)||!same(d.USDC,registry.legacy.USDC)))throw Error('Token identity changed');result.xi=d??undefined;}).catch(()=>{result.xiError='The current iAERO staking configuration is unavailable.';}),
  load('/liq-v3-config.json').then(value=>{result.liq=parseLiqDeployment(value)??undefined;}).catch(()=>{result.liqError='The new LIQ staking configuration is unavailable.';})
 ]);return result;
}
