import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Check the actual publishable bytes, including worker bundles and binary files.
export async function checkReleasePaths(directory){
  const root=resolve(directory),violations=[];
  let files=0;
  async function walk(dir,prefix=''){
    for(const entry of await readdir(dir,{withFileTypes:true})){
      const path=resolve(dir,entry.name),name=prefix+entry.name;
      if(entry.isDirectory())await walk(path,name+'/');
      else if(entry.isFile()){
        files++;
        if((await readFile(path)).includes(Buffer.from('/Users/')))violations.push(name);
      }else throw Error('Unsupported release entry: '+name);
    }
  }
  await walk(root);
  if(!files)throw Error('Release directory is empty.');
  if(violations.length)throw Error('Absolute local user paths in release files: '+violations.sort().join(', '));
  return {files,absoluteUserPaths:0};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const result=await checkReleasePaths(process.argv[2]??'.release/pages');
  console.log(JSON.stringify({status:'RELEASE_PATH_CHECK_PASSED',...result}));
}
