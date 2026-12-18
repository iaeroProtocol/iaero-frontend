import {execFile} from 'node:child_process';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {canonicalReadRequest} from './read-rpc-policy.ts';

// Local UI development uses the existing public read service, with no local
// credentials, database, collector or .env loading. Wallet writes stay in wallets.
export function localPreviewApi(){
 return async(req:IncomingMessage,res:ServerResponse,next:()=>void)=>{
  const local=new URL(req.url??'/','http://127.0.0.1');
  if(!local.pathname.startsWith('/api/'))return next();
  const method=req.method??'GET';
  if(method!=='GET'&&!(method==='POST'&&local.pathname==='/api/base')){res.writeHead(405,{'content-type':'application/json'}).end(JSON.stringify({error:'This local preview proxies public reads only.'}));return;}
  const origin=req.headers.origin;
  if(origin){let permitted=false;try{const u=new URL(origin);permitted=['127.0.0.1','localhost'].includes(u.hostname);}catch{}if(!permitted){res.writeHead(403).end();return;}}
  let body='';
  try{
   if(method==='POST'){
    for await(const chunk of req){body+=chunk.toString();if(Buffer.byteLength(body)>100000)throw Error('Read request too large.');}
    body=canonicalReadRequest(JSON.parse(body));
   }
   const upstream=new URL('https://app.iaero.finance');upstream.pathname=local.pathname;upstream.search=local.search;
   const args=['--silent','--show-error','--max-time','35','--request',method,'--header','Content-Type: application/json','--write-out','\n%{http_code}','--url',upstream.href];
   if(body)args.push('--data-binary','@-');
   const response=await new Promise<string>((resolve,reject)=>{const child=execFile('/usr/bin/curl',args,{maxBuffer:16*1024*1024,timeout:40000},(error,stdout)=>error?reject(Error('Public read service unavailable.')):resolve(stdout));if(body)child.stdin?.end(body);else child.stdin?.end();});
   const split=response.lastIndexOf('\n'),status=Number(response.slice(split+1));
   if(!Number.isInteger(status)||status<100||status>599)throw Error('Public read service unavailable.');
   res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(response.slice(0,split));
  }catch{res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'The public read service is temporarily unavailable. Refresh to try again.'}));}
 };
}
