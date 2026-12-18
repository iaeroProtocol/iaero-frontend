import {validateYieldReport} from '../protocol-data/validate-report';
import {protocolDataUrl} from '../protocol-data/api';
import type {ProtocolYieldReport} from './use-protocol-yield';
export class InvalidProtocolYieldReport extends Error {}
let pending:Promise<ProtocolYieldReport>|undefined;
let pendingSummary:Promise<ProtocolYieldReport>|undefined;
// Public protocol observations are shared by several cards. Component cleanup
// stops its own updates; it must not abort a read another visible card needs.
export function readProtocolYield():Promise<ProtocolYieldReport>{
 if(pending)return pending;
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
 pending=(async()=>{
  const response=await fetch(protocolDataUrl('/api/protocol-yield'),{signal:controller.signal,cache:'no-store'});
  if(!response.ok)throw Error('Protocol yield refresh unavailable.');
  try{return validateYieldReport(await response.json()) as ProtocolYieldReport;}
  catch{throw new InvalidProtocolYieldReport('Protocol yield response is invalid.');}
 })().finally(()=>{clearTimeout(timer);pending=undefined;});
 return pending;
}
export function readProtocolYieldSummary():Promise<ProtocolYieldReport>{
 if(pendingSummary)return pendingSummary;
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
 pendingSummary=(async()=>{
  const response=await fetch(protocolDataUrl('/api/protocol-yield/summary'),{signal:controller.signal,cache:'no-store'});
  if(response.status===404)return readProtocolYield();
  if(!response.ok)throw Error('Protocol yield refresh unavailable.');
  try{return validateYieldReport(await response.json()) as ProtocolYieldReport;}
  catch{throw new InvalidProtocolYieldReport('Protocol yield response is invalid.');}
 })().finally(()=>{clearTimeout(timer);pendingSummary=undefined;});
 return pendingSummary;
}
