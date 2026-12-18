import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkReleasePaths} from '../scripts/check-release-paths.mjs';

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'iaero-release-paths-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
test('rejects a local dependency path in a nested worker bundle',async t=>{
  const dir=await fixture(t);await mkdir(join(dir,'assets'));
  await writeFile(join(dir,'assets','worker.js'),'// ../../Users/example/Developer/app/node_modules/module.js');
  await assert.rejects(checkReleasePaths(dir),/Absolute local user paths.*assets\/worker\.js/);
});
test('checks non-JavaScript and binary release files',async t=>{
  const dir=await fixture(t);
  await writeFile(join(dir,'asset.bin'),Buffer.concat([Buffer.from([0,255]),Buffer.from('/Users/example/'),Buffer.from([0])]));
  await assert.rejects(checkReleasePaths(dir),/asset\.bin/);
});
test('accepts clean nested artifacts and counts every file',async t=>{
  const dir=await fixture(t);await mkdir(join(dir,'assets'));
  await writeFile(join(dir,'index.html'),'<html></html>');
  await writeFile(join(dir,'assets','worker.js'),'// ../node_modules/module.js');
  assert.deepEqual(await checkReleasePaths(dir),{files:2,absoluteUserPaths:0});
});
test('rejects an empty directory instead of reporting a clean release',async t=>{
  await assert.rejects(checkReleasePaths(await fixture(t)),/empty/);
});
