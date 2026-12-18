import type {Address} from 'viem';
export type CompoundIntent={id:number;user:Address;chainId:8453;generation:number;core:Address;vault:Address;amount:bigint;offeredAt:number};
let intent:CompoundIntent|undefined,nextId=0;const listeners=new Set<()=>void>();
export const compoundIntentSnapshot=()=>intent;
export const subscribeCompoundIntent=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
export function offerCompoundIntent(value:Omit<CompoundIntent,'id'|'offeredAt'|'chainId'>){if(value.amount<=0n)throw Error('No received iAERO is available to compound.');intent={...value,id:++nextId,offeredAt:Date.now(),chainId:8453};for(const listener of listeners)listener();}
export function consumeCompoundIntent(id:number){if(intent?.id!==id)return;intent=undefined;for(const listener of listeners)listener();}
export function compoundIntentMatches(value:CompoundIntent,scope:{user?:Address;chainId?:number;generation:number;core:Address;vault:Address},now=Date.now()){
 return value.amount>0n&&value.chainId===8453&&scope.chainId===8453&&value.user.toLowerCase()===scope.user?.toLowerCase()&&value.generation===scope.generation&&value.core.toLowerCase()===scope.core.toLowerCase()&&value.vault.toLowerCase()===scope.vault.toLowerCase()&&now-value.offeredAt>=0&&now-value.offeredAt<=120000;
}
