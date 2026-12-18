import type {Page} from './domain';
export type TransactionWindow={id:string;page:Page;busy:boolean;minimized:boolean};
const windows=new Map<string,TransactionWindow>(),listeners=new Set<()=>void>();
let snapshot='[]';
const publish=()=>{snapshot=JSON.stringify([...windows.values()]);for(const listener of listeners)listener();};
export const transactionWindowSnapshot=()=>snapshot;
export const subscribeTransactionWindows=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
export const hasTransactionWindow=()=>windows.size>0;
export const hasBusyTransactionWindow=()=>[...windows.values()].some(w=>w.busy);
export function updateTransactionWindow(id:string,page:Page,busy:boolean,minimized=false){const old=windows.get(id);if(old?.page===page&&old.busy===busy&&old.minimized===minimized)return;windows.set(id,{id,page,busy,minimized});publish();}
export function removeTransactionWindow(id:string){if(windows.delete(id))publish();}
