// Produce a separate publishable directory. Never overwrite the local preview,
// contact a Cloudflare account, or select credentials during a build.
import {execFileSync} from 'node:child_process';
import {readFile,writeFile,mkdir,copyFile,rm,readdir,realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {checkReleasePaths} from './check-release-paths.mjs';
import {CONTENT_SECURITY_POLICY,HSTS_HEADER,PERMISSIONS_POLICY} from '../worker/security-headers.ts';
// Pages allows 100 rules of at most 100 characters; the build fails rather
// than leave a real file routed to the Worker's missing-file answer.
export function routesFor(files){
 const include=['/api/*','/assets/*','/','/index.html','/landing','/*.*'],exclude=files.filter(f=>f!=='/index.html'&&f!=='/landing.html').sort();
 for(const f of exclude)if(!/^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(f))throw Error('Public file name not supported by _routes.json: '+f);
 if(include.length+exclude.length>100||[...include,...exclude].some(r=>r.length>100))throw Error('Too many public files outside /assets for _routes.json; move them under /assets.');
 return {version:1,include,exclude};
}
// Every published file outside /assets, as a URL path; Pages' own control files are not served.
export async function publicFiles(dir,prefix='/'){
 const out=[];
 for(const entry of await readdir(dir,{withFileTypes:true})){const key=prefix+entry.name;if(entry.isDirectory()){if(key!=='/assets')out.push(...await publicFiles(dir+'/'+entry.name,key+'/'));}else if(!['/_worker.js','/_routes.json','/_headers','/_redirects'].includes(key))out.push(key);}
 return out;
}
async function build(){
const cloudflare=process.argv.includes('--cloudflare'),output=resolve(cloudflare?'.vercel/output/static':'.release/pages'),bundle=resolve('.release/pages-worker');
if(!(await realpath('node_modules')).startsWith((await realpath('.'))+'/'))throw Error('Install dependencies inside frontend with npm ci before building a release.');
await rm(output,{recursive:true,force:true});await rm(bundle,{recursive:true,force:true});await mkdir(output,{recursive:true});
let commit=process.env.CF_PAGES_COMMIT_SHA??process.env.IAERO_RELEASE_COMMIT;
if(!commit)try{commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();}catch{}
execFileSync('npm',['run','build','--','--outDir',output],{stdio:'inherit',env:{...process.env,VITE_PROTOCOL_DATA_URL:'',VITE_APP_STAGE:'production',IAERO_RELEASE_COMMIT:commit??''}});
const config=JSON.parse(await readFile(output+'/frontend-config.json','utf8'));if(config.protocolDataOrigin)throw Error('Release must use its same-origin shared-history API.');
execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','deploy','--config','config/wrangler.pages-build.jsonc','--dry-run','--outdir',bundle],{stdio:'inherit'});
await copyFile(bundle+'/pages.js',output+'/_worker.js');
async function removeMaps(dir){for(const entry of await readdir(dir,{withFileTypes:true})){const path=dir+'/'+entry.name;if(entry.isDirectory())await removeMaps(path);else if(entry.name.endsWith('.map'))await rm(path);}}await removeMaps(output);
// Worker routes. /api/* and /assets/* as before. [AUDIT 2026-11-17 D-M5] '/' and
// '/index.html' so the apex host's page requests can move to app.iaero.finance.
// [AUDIT 2026-11-17 D extra] '/*.*' (any path with a dot) so a missing file is a
// no-store 404 rather than the SPA page; every real file outside /assets is
// excluded by its exact path (derived from this build's output, never typed),
// so real files never invoke the Worker and keep their caching. Extension-less
// page paths still get the SPA page straight from Pages.
await writeFile(output+'/_routes.json',JSON.stringify(routesFor(await publicFiles(output)))+'\n');
await writeFile(output+'/_headers',`/*\n  ! Access-Control-Allow-Origin\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: DENY\n  Referrer-Policy: strict-origin-when-cross-origin\n  Permissions-Policy: ${PERMISSIONS_POLICY}\n  Strict-Transport-Security: ${HSTS_HEADER}\n  Content-Security-Policy: ${CONTENT_SECURITY_POLICY}\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n/fonts/*\n  Cache-Control: public, max-age=31536000, immutable\n/index.html\n  Cache-Control: no-cache\n/landing\n  Cache-Control: no-cache\n/landing.html\n  Cache-Control: no-cache\n/rift-notify-sw.js\n  Cache-Control: no-cache\n`);
await checkReleasePaths(output);
const files=[];async function seal(dir,prefix=''){for(const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const path=dir+'/'+entry.name,key=prefix+entry.name;if(entry.isDirectory())await seal(path,key+'/');else{const bytes=await readFile(path);files.push({path:key,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}}}await seal(output);
await writeFile(resolve('.release/PAGES_MANIFEST.json'),JSON.stringify({version:1,createdAt:new Date().toISOString(),status:'BUILT; PUBLICATION_AND_LIVE_SMOKE_TEST_PENDING',sameOriginHistory:true,files},null,2)+'\n');
console.log(JSON.stringify({status:'PAGES_BUILD_COMPLETE',files:files.length,directory:cloudflare?'.vercel/output/static':'.release/pages',published:false}));
}
// Run only as a script, so tests can import routesFor without building.
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await build();
