import {defineConfig} from 'vitest/config';
import tailwindcss from '@tailwindcss/vite';
import {fileURLToPath} from 'node:url';
import {baseApiMiddleware} from './server/base-rpc.ts';
import {localPreviewApi} from './server/local-preview-api.ts';
const previewReads=()=>process.env.IAERO_LOCAL_PUBLIC_API==='1'?localPreviewApi():baseApiMiddleware({collect:false});

export default defineConfig({
  envDir: false,
  cacheDir: '.local-vite-cache-post-cutover',
  resolve: {alias:{'@':fileURLToPath(new URL('./src/restored',import.meta.url))}},
  plugins: [tailwindcss(),{name:'public-client-routing',generateBundle(){const commit=process.env.IAERO_RELEASE_COMMIT;this.emitFile({type:'asset',fileName:'frontend-config.json',source:JSON.stringify({protocolDataOrigin:process.env.VITE_PROTOCOL_DATA_URL||null,stage:process.env.VITE_APP_STAGE==='production'?'production':'local',sourceCommit:commit&&/^[0-9a-f]{40}$/.test(commit)?commit:null})+'\n'});}},{name:'local-base-read-api',configureServer(server){server.middlewares.use(previewReads());},configurePreviewServer(server){server.middlewares.use(previewReads());}}],
  server: {host: '127.0.0.1', port: 4317, strictPort: true},
  preview: {host: '127.0.0.1', port: 4317, strictPort: true},
  define: {
    'process.env.NEXT_PUBLIC_SAERO_ENABLED': 'false',
    'process.env.NEXT_PUBLIC_SAERO_ADDRESSES_JSON': 'undefined'
  },
  build: {sourcemap: true,reportCompressedSize:false,rolldownOptions:{input:{index:fileURLToPath(new URL('./index.html',import.meta.url)),landing:fileURLToPath(new URL('./landing.html',import.meta.url))},onLog(level,log,handler){if(log.code==='MODULE_LEVEL_DIRECTIVE')return;handler(level,log);},
    // Asset-name salt (17 Nov 2026 blank-page incident): bump it to give every built file a new URL, so browsers and
    // edges that cached a bad answer for an old URL never request it again. r2 = after the incident.
    output:{entryFileNames:'assets/[name]-[hash]-r2.js',chunkFileNames:'assets/[name]-[hash]-r2.js',assetFileNames:'assets/[name]-[hash]-r2[extname]'}}},
  test: {include: ['test/**/*.test.ts']}
});
