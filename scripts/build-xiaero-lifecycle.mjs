import {build} from 'vite';
import {resolve} from 'node:path';
await build({
  configFile:resolve('vite.config.ts'),
  publicDir:false,
  build:{outDir:resolve('artifacts/xiaero-lifecycle'),emptyOutDir:true,rolldownOptions:{input:resolve('test/browser/xiaero-lifecycle.html')}},
});
