// Start with an empty state and no project SDK, including on the oldest supported Node.
import assert from 'node:assert/strict';
import {mkdtemp,cp,rm,readFile,writeFile,stat,readdir} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL,fileURLToPath} from 'node:url';

const from=fileURLToPath(new URL('../../scripts/update', import.meta.url));
const dir=await mkdtemp(join(tmpdir(),'legatus recovery ž-'));
try {
    const cache=join(dir,'state'), isolated=join(dir,'scripts','update');
    await cp(from, isolated, {recursive:true,filter:f=>basename(f)!=='node_modules'});
    await cp(join(from,'..','npm-host.mjs'),join(dir,'scripts','npm-host.mjs'));
    const runtime=await import(pathToFileURL(join(isolated,'process.mjs')).href);
    const {digest,isCurrentVerifier}=await import(pathToFileURL(join(isolated,'core.mjs')).href);
    const {inspect}=await import(pathToFileURL(join(isolated,'verifier-cache.mjs')).href);
    const hash=digest(await readFile(join(isolated,'package-lock.json')));
    assert.deepEqual((await readdir(join(dir,'scripts'))).sort(),['npm-host.mjs','update']);
    const {node,libs}=await runtime.verifier(cache);
    assert.ok(isCurrentVerifier((await runtime.run(node,['-p','process.versions.node'],{cwd:dir})).trim()));
    await inspect(libs,hash);
    const identity=join(libs,'node_modules','@sigstore','verify','package.json');
    const before=await readFile(identity);
    const lock=JSON.parse(await readFile(join(libs,'package-lock.json')));
    assert.equal(JSON.parse(before).version,lock.packages['node_modules/@sigstore/verify'].version);
    const ready=join(libs,'.ready');
    const stamp=await stat(ready,{bigint:true});
    assert.deepEqual(await runtime.verifier(cache),{node,libs});
    assert.equal((await stat(ready,{bigint:true})).mtimeNs,stamp.mtimeNs);
    const mutant=Buffer.from(before);
    mutant[0]^=1;
    await writeFile(identity,mutant);
    await assert.rejects(inspect(libs,hash),{code:'VERIFIER_INCOMPLETE'});
    assert.deepEqual(await runtime.verifier(cache),{node,libs});
    await inspect(libs,hash);
    assert.deepEqual(await readFile(identity),before);
    await rm(join(libs,'node_modules','ajv','dist','2019.js'));
    await assert.rejects(inspect(libs,hash),e=>['VERIFIER_INCOMPLETE','ENOENT'].includes(e.code));
    assert.deepEqual(await runtime.verifier(cache),{node,libs});
    await inspect(libs,hash);
    assert.equal((await readdir(join(cache,'libraries'))).filter(f=>f.startsWith('.incomplete-')).length,2);
    console.log(JSON.stringify({os:process.platform,arch:process.arch,host:process.version,
        verifier:JSON.parse(before).version,lock:hash,reused:true,restored:['corrupt','missing']}));
} finally {
    await rm(dir,{recursive:true,force:true,maxRetries:5});
}
