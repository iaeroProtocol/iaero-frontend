import type {Address,Hash} from 'viem';
import type {CurrentPositions} from './current-positions-read';
import type {LiveState} from './types';

export type CurrentPositionRead={address:Address;walletChain?:number;generation:number;confirmation?:Hash;loading:boolean;data?:CurrentPositions;error?:string};
export function matchingCurrentPositionRead(live:Pick<LiveState,'address'|'chainId'|'confirmedHashes'|'currentPositionRead'>,generation:number){
 const read=live.currentPositionRead;
 return read&&live.address&&read.address.toLowerCase()===live.address.toLowerCase()&&read.walletChain===live.chainId&&read.generation===generation&&read.confirmation===live.confirmedHashes?.at(-1)&&(!read.data||read.data.address.toLowerCase()===read.address.toLowerCase()&&read.data.wallet.address.toLowerCase()===read.address.toLowerCase())?read:undefined;
}
export function transientCurrentReadError(error:unknown){
 for(let e:any=error,n=0;e&&n<12;e=e.cause,n++)if(['HttpRequestError','TimeoutError','WebSocketRequestError','SocketClosedError'].includes(e.name)||e.name==='TypeError'&&/fetch|network/i.test(e.message??''))return true;
 return false;
}
export function sameDisplayDeployment(a:unknown,b:unknown){
 const canonical=(value:any):any=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):typeof value==='string'&&/^0x[\da-f]+$/i.test(value)?value.toLowerCase():value;
 return !!a&&!!b&&JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
}
