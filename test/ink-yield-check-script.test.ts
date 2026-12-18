import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import {spawn} from 'node:child_process';
import {createServer,type Server} from 'node:http';
import {fileURLToPath} from 'node:url';

// Review L1: an RPC failure must never print the RPC URL (a paid URL carries its key in the path).
const script=fileURLToPath(new URL('../scripts/ink-yield-read-only-check.mjs',import.meta.url)),sentinel='SENTINEL-KEY-7f3a9c41d2';
const PORT=8893,REFUSED=8894;let server:Server;
beforeAll(async()=>{server=createServer((_req,res)=>{res.writeHead(403,{'content-type':'text/html'});res.end('<html>forbidden</html>');});await new Promise<void>(done=>server.listen(PORT,'127.0.0.1',done));});
afterAll(async()=>{await new Promise(done=>server.close(done));});
function run(extra:Record<string,string>){
 const env:Record<string,string>={PATH:process.env.PATH??'',HOME:process.env.HOME??'',...extra};
 return new Promise<{code:number|null;output:string}>((resolve,reject)=>{
  const child=spawn(process.execPath,[script],{env,cwd:fileURLToPath(new URL('..',import.meta.url))});let output='';
  child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);child.on('error',reject);child.on('close',code=>resolve({code,output}));
 });
}
describe('Ink check script output',()=>{
 it.each([
  ['an HTTP 403 from the Ink override',{INK_CHECK_INK_RPC_URL:`http://127.0.0.1:${PORT}/v2/${sentinel}`}],
  ['an HTTP 403 from the Base URL',{INK_CHECK_BASE_RPC_URL:`http://127.0.0.1:${PORT}/v2/${sentinel}`}],
  ['a refused connection',{INK_CHECK_INK_RPC_URL:`http://127.0.0.1:${REFUSED}/v2/${sentinel}`}],
 ])('prints no URL or key after %s',async(_name,extra)=>{
  const {code,output}=await run(extra);
  expect(code).toBe(1);expect(output).toContain('check failed:');
  expect(output).not.toContain(sentinel);expect(output).not.toMatch(/https?:\/\//);expect(output).not.toContain('127.0.0.1:');
 },30000);
});
