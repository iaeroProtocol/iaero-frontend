export const CONTENT_SECURITY_POLICY=[
 "default-src 'self'",
 "base-uri 'self'",
 "object-src 'none'",
 "frame-ancestors 'none'",
 "form-action 'self'",
 // Cloudflare Bot Management (JSD) injects a per-request inline script into index.html at the edge.
 // External script origins and eval remain blocked.
 "script-src 'self' 'unsafe-inline'",
 "style-src 'self' 'unsafe-inline'",
 "font-src 'self' data:",
 "img-src 'self' data: blob: https:",
 "worker-src 'self'",
 "frame-src 'self' https://verify.walletconnect.com https://verify.walletconnect.org https://secure.walletconnect.com https://secure.walletconnect.org",
 "connect-src 'self' https://api.rift.trade https://coins.llama.fi https://mempool.space https://api.hyperliquid.xyz https://ethereum-rpc.publicnode.com https://eth.drpc.org https://arb1.arbitrum.io https://arbitrum-one-rpc.publicnode.com https://base-rpc.publicnode.com https://base.drpc.org https://mainnet.base.org https://*.walletconnect.com https://*.walletconnect.org wss://*.walletconnect.com wss://*.walletconnect.org https://*.reown.com wss://*.reown.com https://api.web3modal.org https://api.web3modal.com https://explorer-api.walletconnect.com"
].join('; ');
export const API_CONTENT_SECURITY_POLICY="default-src 'none'; frame-ancestors 'none'";
export const PERMISSIONS_POLICY='camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()';
export const HSTS_HEADER='max-age=31536000; includeSubDomains';
export function applySecurityHeaders(headers:Headers,options:{https:boolean;api?:boolean}){
 headers.set('x-content-type-options','nosniff');
 headers.set('x-frame-options','DENY');
 headers.set('referrer-policy','strict-origin-when-cross-origin');
 headers.set('permissions-policy',PERMISSIONS_POLICY);
 headers.set('content-security-policy',options.api?API_CONTENT_SECURITY_POLICY:CONTENT_SECURITY_POLICY);
 if(options.https)headers.set('strict-transport-security',HSTS_HEADER);
}
