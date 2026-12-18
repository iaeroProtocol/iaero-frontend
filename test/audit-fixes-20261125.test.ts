import {afterEach,describe,expect,it,vi} from 'vitest';
import {existsSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {parsePageHash} from '../src/store';
import {annualisedApy,CAPITAL_BASIS,simpleApr} from '../src/protocol-data/yield-model';
import {SERVER_CLOCK_SKEW_MS,YIELD_REPORT_MAX_AGE_MS,yieldFreshness} from '../src/protocol-data/yield-freshness';
import {validateYieldReport} from '../src/protocol-data/validate-report';
import {realisedAvailable} from '../src/live/realised-rewards-view';
import {observedIaeroYield} from '../src/live/iaero-yield';
import {currentIaeroPrice} from '../src/live/axiaero-model';
import {createReadRpcFetch,MAX_RETRY_AFTER_MS} from '../server/read-rpc-fetch';
import {createAppReadApi} from '../worker/app-api';
import {createPagesHandler,type PagesEnv} from '../worker/pages';
import {CONTENT_SECURITY_POLICY,API_CONTENT_SECURITY_POLICY,PERMISSIONS_POLICY,HSTS_HEADER} from '../worker/security-headers';
import worker from '../worker/index';
import {readProtocolYieldSummary} from '../src/live/protocol-yield-read';
import {loadAxiaeroInsight,parsePublicAxiReport,resetAxiaeroCaches} from '../src/live/axiaero-read';
import deploymentJson from '../public/xiaero-config.json';
import registry from '../config/base.registry.json';
import policy from '../config/protocol-yield.json';
import {realisedReport} from './helpers/realised-report';
import type {XiDeployment} from '../src/live/xiaero-client';
import type {Bootstrap} from '../src/live/types';
import type {YieldDB} from '../worker/d1-store';

afterEach(()=>{
  vi.unstubAllGlobals();
  resetAxiaeroCaches();
});

const baseReport=(now=Date.now())=>{
  const income=1000000000000000000n,capital=500000000000000000000n,windowSeconds=604800;
  const netIncome=income*8000n/10000n,stakedCapital=250000000000000000000n;
  const apy=annualisedApy(income,capital,windowSeconds)!,apr=simpleApr(income,capital,windowSeconds)!;
  const netApy=annualisedApy(netIncome,stakedCapital,windowSeconds)!,netApr=simpleApr(netIncome,stakedCapital,windowSeconds)!;
  const end=Math.floor(now/1000);
  return {
    positionId:'1584',
    status:'ready',
    createdAt:new Date(now-86400_000).toISOString(),
    readAtMs:now,
    asOfTimestamp:end,
    summary:{
      historyComplete:true,
      receivedValueUsdcWad:income.toString(),
      receivedPartial:false,
      pendingValueUsdcWad:'0',
      pendingPartial:false,
      receivedApy7d:apy,
      earnedApy7d:apy,
      apyUnavailableReason:null,
      annualised:{
        windowSeconds,
        windowStart:end-windowSeconds,
        windowEnd:end,
        earnedIncomeUsdcWad:income.toString(),
        receivedIncomeUsdcWad:income.toString(),
        capitalUsdcWad:capital.toString(),
        capitalBasis:CAPITAL_BASIS,
        earnedApy:apy,
        grossApy:apy,
        grossApr:apr,
        receivedApy:apy,
        stakersNetApy:netApy,
        stakersNetApr:netApr,
        stakersNetIncomeUsdcWad:netIncome.toString(),
        stakersCapitalUsdcWad:stakedCapital.toString(),
        stakersBps:8000,
        stakersNetUnavailableReason:null,
        iaeroPriceUsdcWad:'500000000000000000',
        iaeroTotalSupply:'1000000000000000000000',
        iaeroDecimals:18,
        iaeroPriceObservedAt:end-120,
        iaeroPriceBlock:'100',
        xiaeroTotalStaked:'500000000000000000000',
        earnedPriceObservedAt:end-120,
        provisional:false,
        qualification:'verified',
        unverifiedChainIds:[],
        earnedUnavailableReason:null,
        receivedUnavailableReason:null
      }
    },
    chains:[{name:'Base',chainId:8453,providers:2,status:'ready',explorer:'https://basescan.org',historyComplete:true}],
    assets:[],
    claims:[],
    storedClaims:0,
    storedObservations:1,
    errors:[]
  };
};

describe('M1: hash routing & skip-link protection',()=>{
  it('ignores #main-content and preserves the active page',()=>{
    expect(parsePageHash('#main-content','portfolio')).toBe('portfolio');
    expect(parsePageHash('#main-content','overview')).toBe('overview');
    expect(parsePageHash('#main-content','liq')).toBe('liq');
  });
  it('normalizes casing and strips query parameters on route hashes',()=>{
    expect(parsePageHash('#Overview','earn')).toBe('overview');
    expect(parsePageHash('#portfolio?ref=1','earn')).toBe('portfolio');
    expect(parsePageHash('#LIQ?tab=claim','earn')).toBe('liq');
    expect(parsePageHash('#unknown','portfolio')).toBe('earn');
  });
});

describe('M3: aligned 60s server clock-skew tolerance on read-only displays',()=>{
  it('exports SERVER_CLOCK_SKEW_MS = 60000 matching config/protocol-yield.json',()=>{
    expect(SERVER_CLOCK_SKEW_MS).toBe(60_000);
  });
  it('accepts server timestamps up to 60s ahead of a slow client clock and rejects >60s',()=>{
    const now=Date.now();
    expect(()=>validateYieldReport(baseReport(now+30_000))).not.toThrow();
    expect(()=>validateYieldReport(baseReport(now+65_000))).toThrow();

    expect(realisedAvailable(realisedReport(now+30_000),now)).toBe(true);
    expect(realisedAvailable(realisedReport(now+60_001),now)).toBe(false);

    const makeBoot=(readAtMs:number)=>({
      readCoverage:{accepted:true},
      snapshot:{block:'100',timestamp:Math.floor(readAtMs/1000),independentProviders:2},
      metrics:{
        market:{iaeroPriceUsdcWad:'500000000000000000',readAtMs,asOfBlock:'100',blockTimestamp:Math.floor(readAtMs/1000),readProviders:2},
        iaeroStaking:{
          iaeroTotalSupply:'1000000000000000000000',
          iaeroDecimals:18,
          xiaeroTotalStaked:'500000000000000000000',
          stakersBps:8000,
          readAtMs,
          asOfBlock:'100',
          readProviders:2
        }
      }
    }) as unknown as Bootstrap;
    expect(observedIaeroYield(baseReport(now+30_000) as any,makeBoot(now+30_000),now).apy).not.toBeNull();
    expect(observedIaeroYield(baseReport(now+60_001) as any,makeBoot(now+60_001),now).apy).toBeNull();
    const priceOk=currentIaeroPrice(makeBoot(now+30_000),now),priceBad=currentIaeroPrice(makeBoot(now+60_001),now);
    expect('priceWad' in priceOk ? priceOk.priceWad : undefined).toBe(500000000000000000n);
    expect('priceWad' in priceBad).toBe(false);
  });
});

describe('M4: bounded Retry-After and transient RPC failover',()=>{
  it('caps extreme Retry-After values at MAX_RETRY_AFTER_MS without poisoning startTimes',async()=>{
    let time=1000;
    const startTimes=new Map<string,number>();
    const replies=[new Response('rate limited',{status:429,headers:{'retry-after':'300'}}),Response.json({jsonrpc:'2.0',id:1,result:'0x1'})];
    const fetcher=vi.fn(async()=>replies.shift()!);
    const api=createReadRpcFetch({fetchImpl:fetcher as any,now:()=>time,sleep:async ms=>{time+=ms;},states:new Map(),startTimes});
    const url='https://base-mainnet.infura.io/v3/retry-cap-test';
    const reply=await api(url,{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_chainId',params:[]})});
    expect(reply.status).toBe(200);
    expect(MAX_RETRY_AFTER_MS).toBe(10_000);
    expect(time).toBeLessThanOrEqual(1000+MAX_RETRY_AFTER_MS+1000);
    for(const nextAt of startTimes.values())expect(nextAt).toBeLessThanOrEqual(time+MAX_RETRY_AFTER_MS);
  });

  it('fails over from primary 503 to secondary RPC on /api/base, while still refusing 302 without failover',async()=>{
    const env={BASE_READ_RPC_URLS:'["https://first.example/private","https://second.example/private"]'};
    const calls:string[]=[];
    const fetchImpl=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=String(input);calls.push(url);
      if(url.startsWith('https://first.example'))return new Response('down',{status:503});
      const parsed=JSON.parse(String(init?.body??'[]'));
      return Response.json(Array.isArray(parsed)?parsed.map((item:any)=>({jsonrpc:'2.0',id:item.id,result:'0x2105'})):{jsonrpc:'2.0',id:parsed.id,result:'0x2105'});
    });
    const api=createAppReadApi(env,{fetchImpl:fetchImpl as any,inspect:async()=>({legacyReady:true,snapshot:{independentProviders:2}})});
    const reply=await api(new Request('https://app.example/api/base',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_chainId',params:[]})}));
    expect(reply.status).toBe(200);
    expect((await reply.json() as any).result).toBe('0x2105');
    expect(calls.some(u=>u.startsWith('https://first.example'))).toBe(true);
    expect(calls.some(u=>u.startsWith('https://second.example'))).toBe(true);

    const redirectFetch=vi.fn(async()=>new Response('',{status:302,headers:{location:'https://attacker.example'}}));
    const apiRedirect=createAppReadApi(env,{fetchImpl:redirectFetch as any,inspect:async()=>({legacyReady:true,snapshot:{independentProviders:2}})});
    const redirected=await apiRedirect(new Request('https://app.example/api/base',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_chainId',params:[]})}));
    expect(redirected.status).toBe(503);
    expect(redirectFetch).toHaveBeenCalledTimes(1);
  });
});

describe('M5: WalletConnect metadata icon',()=>{
  it('uses an existing PNG icon instead of missing /favicon.svg',()=>{
    const wc=readFileSync(resolve(process.cwd(),'src/live/walletconnect.ts'),'utf8');
    expect(wc).toContain('/upscaled_iaero_pfp.png');
    expect(wc).not.toContain('/favicon.svg');
    expect(existsSync(resolve(process.cwd(),'public/upscaled_iaero_pfp.png'))).toBe(true);
  });
});

describe('M6: security headers and same-origin CORS hygiene',()=>{
  const pagesEnv={
    BASE_READ_RPC_URLS:'["https://first.example/a","https://second.example/b"]',
    APP_ALLOWED_ORIGINS:'["https://app.example"]',
    ASSETS:{fetch:vi.fn(async()=>new Response('<!doctype html><main>iAERO</main>',{headers:{'content-type':'text/html; charset=utf-8'}}))},
    YIELD_DB:{} as any
  } as PagesEnv;

  it('attaches CSP, Permissions-Policy, and HTTPS-only HSTS to HTML responses',async()=>{
    const handler=createPagesHandler();
    const httpsRes=await handler(new Request('https://app.example/'),pagesEnv);
    expect(httpsRes.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
    expect(httpsRes.headers.get('permissions-policy')).toBe(PERMISSIONS_POLICY);
    expect(httpsRes.headers.get('strict-transport-security')).toBe(HSTS_HEADER);
    expect(httpsRes.headers.get('x-frame-options')).toBe('DENY');
    expect(httpsRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(httpsRes.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');

    const httpRes=await handler(new Request('http://localhost:8875/'),pagesEnv);
    expect(httpRes.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
    expect(httpRes.headers.get('strict-transport-security')).toBeNull();
  });

  it('applies API CSP and strips wildcard ACAO on same-origin Pages API replies',async()=>{
    const shared=vi.fn(async()=>new Response(JSON.stringify({ok:true}),{status:200,headers:{'content-type':'application/json','access-control-allow-origin':'*'}}));
    const handler=createPagesHandler({history:shared as any});
    const res=await handler(new Request('https://app.example/api/protocol-yield'),pagesEnv);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toBe(API_CONTENT_SECURITY_POLICY);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('strict-transport-security')).toBe(HSTS_HEADER);
  });
});

describe('L6: yieldFreshness includes realised receipt & unsold-pool deadlines',()=>{
  it('computes nextDeadlineMs from realised.readAtMs and realised.windowEnd',()=>{
    const now=1_800_000_000_000;
    const realised=realisedReport(now-100_000);
    const report={...baseReport(now),realised};
    const freshness=yieldFreshness(report as any,now);
    const expectedReadDeadline=realised.readAtMs+YIELD_REPORT_MAX_AGE_MS+1;
    expect(freshness.nextDeadlineMs).toBeLessThanOrEqual(expectedReadDeadline);

    const oldWindowRealised={...realisedReport(now),windowEnd:Math.floor(now/1000)-(policy.pricing.maxAgeSeconds-100)};
    const f2=yieldFreshness({...baseReport(now),realised:oldWindowRealised} as any,now);
    expect(f2.nextDeadlineMs).toBe((oldWindowRealised.windowEnd+policy.pricing.maxAgeSeconds)*1000+1);
  });
});

describe('L8 & O3: worker bad cursor 400, no-store error caching, and compact summary endpoint',()=>{
  const makeDb=(reportRow:any=null)=>({
    prepare:()=>({
      bind:()=>({
        first:async()=>reportRow,
        all:async()=>({results:[]}),
        run:async()=>({})
      }),
      first:async()=>reportRow,
      all:async()=>({results:[]})
    }),
    batch:async()=>[]
  }) as unknown as YieldDB;

  it('returns 400 with cache-control: no-store on invalid history cursor',async()=>{
    const res=await worker.fetch(new Request('https://yield.example/api/protocol-yield/history?claimsAfter=abc'),{YIELD_DB:makeDb()});
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('returns cache-control: no-store on 503 INDEXING responses',async()=>{
    const res=await worker.fetch(new Request('https://yield.example/api/protocol-yield'),{YIELD_DB:makeDb()});
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('serves a compact validated /api/protocol-yield/summary without assets, claims, or realised arrays',async()=>{
    const now=Date.now();
    const full={...baseReport(now),assets:[{chainId:8453,token:registry.legacy.USDC,amount:'1',decimals:6,symbol:'USDC',valueUsdcWad:'1000000000000'}],realised:realisedReport(now),receivedHistory:[{timestamp:Math.floor(now/1000),from:1,to:2,claims:1,valueUsdcWad:'1',partial:false}]};
    const res=await worker.fetch(new Request('https://yield.example/api/protocol-yield/summary'),{YIELD_DB:makeDb({data:JSON.stringify(full),updatedAt:now})});
    expect(res.status).toBe(200);
    const body=await res.json() as any;
    expect(()=>validateYieldReport(body)).not.toThrow();
    expect(body.assets).toEqual([]);
    expect(body.claims).toEqual([]);
    expect(body.realised).toBeUndefined();
    expect(body.receivedHistory).toBeUndefined();
    expect(body.summary.annualised.earnedApy).toBe(full.summary.annualised.earnedApy);
  });

  it('readProtocolYieldSummary fetches /api/protocol-yield/summary and falls back to /api/protocol-yield on 404',async()=>{
    const summaryPayload=baseReport();
    const fetcher=vi.fn()
      .mockResolvedValueOnce(new Response('not found',{status:404}))
      .mockResolvedValueOnce(Response.json(summaryPayload));
    vi.stubGlobal('fetch',fetcher);
    const report=await readProtocolYieldSummary();
    expect(report.positionId).toBe('1584');
    expect(String(fetcher.mock.calls[0][0])).toContain('/api/protocol-yield/summary');
    expect(String(fetcher.mock.calls[1][0])).toMatch(/\/api\/protocol-yield$/);
  });
});

describe('O2 & O5: compact /api/contracts, HEAD support, and /api/axiaero/public fast path',()=>{
  it('omits tokenFilter when /api/contracts?compact=1 is requested and preserves it by default',async()=>{
    const boot={legacyReady:true,snapshot:{independentProviders:2},tokenFilter:{chainId:8453,addresses:['0x0000000000000000000000000000000000000001'],symbolPatterns:[]}};
    const api=createAppReadApi({BASE_READ_RPC_URLS:'["https://a.example/k","https://b.example/k"]'},{inspect:async()=>boot});
    const full=await (await api(new Request('https://app.example/api/contracts'))).json() as any;
    expect(full.tokenFilter).toBeDefined();
    const compact=await (await api(new Request('https://app.example/api/contracts?compact=1'))).json() as any;
    expect(compact.tokenFilter).toBeUndefined();
    expect(compact.legacyReady).toBe(true);
    const head=await api(new Request('https://app.example/api/contracts',{method:'HEAD'}));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it('validates /api/axiaero/public responses and skips direct RPC when disconnected',async()=>{
    const d=deploymentJson as unknown as XiDeployment;
    const now=Date.now(),ts=Math.floor(now/1000);
    const validReport={
      version:1,
      chainId:8453,
      core:d.core,
      vault:d.vault,
      snapshot:{block:'54000000',blockHash:'0x'+'ab'.repeat(32),timestamp:ts,at:now,perShare:{receipts:'1050000000000000000',usdc:'12000'}},
      yields:{realized:{point:{block:'53700000',timestamp:ts-604800,receipts:'1030000000000000000',usdc:'0'}}}
    };
    const parsed=parsePublicAxiReport(validReport,d,now);
    expect(parsed.snapshot.block).toBe(54000000n);
    expect(parsed.snapshot.perShare.receipts).toBe(1050000000000000000n);
    expect(parsed.yields.realized && 'point' in parsed.yields.realized ? parsed.yields.realized.point.receipts : 0n).toBe(1030000000000000000n);
    expect(()=>parsePublicAxiReport({...validReport,vault:registry.legacy.USDC},d,now)).toThrow();
    expect(()=>parsePublicAxiReport({...validReport,snapshot:{...validReport.snapshot,perShare:{receipts:'-5',usdc:'0'}}},d,now)).toThrow();

    const rpcSpy=vi.fn(()=>{throw Error('RPC should not be called');});
    const publicFetcher=vi.fn(async()=>Response.json(validReport));
    const insight=await loadAxiaeroInsight({getBlock:rpcSpy} as any,d,undefined,undefined,{publicFetcher:publicFetcher as any});
    expect(publicFetcher).toHaveBeenCalledTimes(1);
    expect(rpcSpy).not.toHaveBeenCalled();
    expect(insight.snapshot.perShare.receipts).toBe(1050000000000000000n);
    expect(insight.yields.realized && 'point' in insight.yields.realized ? insight.yields.realized.point.receipts : 0n).toBe(1030000000000000000n);
  });
});
