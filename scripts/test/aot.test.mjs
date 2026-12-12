import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createHash} from 'node:crypto';
import {workspace,write} from './fixtures.mjs';
import {createPackage,extractPackage} from '../lib/archive.mjs';
import {generateKeyPair,verifyIndex} from '../lib/sign.mjs';
import {prepareAot,TARGETS} from '../prepare-aot.mjs';
import {emitCorpus,officialInputs} from '../aot-contract.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
test('the trusted publisher discards handed-over native code and binds generated code to WASM and package identity',async t=>{
 const root=workspace(t),id='loog.lsp.gopls',folder=path.join(root,id),target=TARGETS['windows-x86_64'];
 write(folder,'manifest.json',{id,version:'0.2.4',component:'extension.wasm'});write(folder,'extension.wasm','test-wasm');write(folder,'aot/evil.cwasm','untrusted');
 const input=path.join(root,id+'-0.2.4-windows-x86_64.loogext');await createPackage(folder,input,id);
 const key=generateKeyPair(),out=path.join(root,'out');let count=0;
 await prepareAot([input],{privatePem:key.privatePem,keyId:'test',keys:{test:key.publicRaw},out,work:path.join(root,'work'),compile:(wasm,triple,code,metadata)=>{
  assert.equal(triple,target);assert.ok(!fs.existsSync(path.join(path.dirname(wasm),'aot/evil.cwasm')));count++;
  const bytes=Buffer.from('compiler-owned-code');fs.writeFileSync(code,bytes);fs.writeFileSync(metadata,JSON.stringify({profile:'loog-wasmtime-50.0.1-portable-v1',target:triple,compatibility:'test',wasm_sha256:hash(fs.readFileSync(wasm)),code_sha256:hash(bytes)}));
 }});
 const unpacked=await extractPackage(path.join(out,path.basename(input)),path.join(root,'verified'),id),dir=path.join(unpacked,'aot',target);
 const bytes=fs.readFileSync(path.join(dir,'manifest.json'));
 assert.equal(count,1);assert.equal(JSON.parse(bytes).version,'0.2.4');
 assert.ok(verifyIndex(Buffer.concat([Buffer.from('loog.extension.aot.v1\0'),bytes]),fs.readFileSync(path.join(dir,'manifest.sig'),'utf8'),{test:key.publicRaw}).ok);
 assert.ok(!verifyIndex(bytes,fs.readFileSync(path.join(dir,'manifest.sig'),'utf8'),{test:key.publicRaw}).ok);
});
test('a mismatched publication authority is refused before compilation',async t=>{
 const root=workspace(t),a=generateKeyPair(),b=generateKeyPair();let compiled=false;
 await assert.rejects(prepareAot([],{privatePem:a.privatePem,keyId:'test',keys:{test:b.publicRaw},out:path.join(root,'out'),work:path.join(root,'work'),compile:()=>compiled=true}),/publication authority/);
 assert.equal(compiled,false);
});
test('AOT signing never sees the index key',()=>{
 const source=fs.readFileSync(new URL('../prepare-aot.mjs',import.meta.url),'utf8');assert.match(source,/delete env.LOOG_INDEX_KEY/);
 assert.equal(Object.keys(TARGETS).length,6);
});

test('conformance refuses divergent platform WASM before certifying an ABI corpus',async t=>{
 const root=workspace(t),id='loog.lsp.gopls',files=[];
 for(const [platform,wasm]of [['windows-x86_64','first'],['linux-x86_64','different']]){
  const folder=path.join(root,platform,id);write(folder,'manifest.json',{id,version:'0.2.4',component:'extension.wasm'});write(folder,'extension.wasm',wasm);
  const file=path.join(root,id+'-0.2.4-'+platform+'.loogext');await createPackage(folder,file,id);files.push(file);
 }
 assert.equal(officialInputs(files).length,2);
 await assert.rejects(emitCorpus(files,path.join(root,'corpus'),{compiler:'must-not-run',work:path.join(root,'work')}),/Platform build inputs disagree/);
 assert.ok(!fs.existsSync(path.join(root,'corpus/public-key.txt')));
});
