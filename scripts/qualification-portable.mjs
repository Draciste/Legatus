// Release jobs also test the fallback when the host already has a current Node.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {digest,isCurrentVerifier} from './update/core.mjs';
import {portableVerifier,run} from './update/process.mjs';

export async function inspectPins(load=name=>readFile(new URL('update/'+name,import.meta.url))) {
    const pkg=await load('portable-node/package.json');
    const lock=await load('portable-node/package-lock.json');
    const {node}=JSON.parse(await load('verifier-files.json'));
    assert.equal(digest(pkg),node.manifest);
    assert.equal(digest(lock),node.lock);
    const pins=JSON.parse(pkg).optionalDependencies;
    const {packages}=JSON.parse(lock);
    assert.deepEqual(packages[''].optionalDependencies,pins);
    const names=[];
    for(const platform of ['darwin','linux','win32'])for(const arch of ['x64','arm64']){
        const name=(platform==='darwin'&&arch==='arm64'?'node-bin-darwin':'node-'+(platform==='win32'?'win':platform))+'-'+arch;
        names.push(name);
        const row=packages['node_modules/'+name];
        assert.equal(row.version,pins[name]);
        assert.equal(row.optional,true);
        assert.equal(row.resolved,'https://registry.npmjs.org/'+name+'/-/'+name+'-'+row.version+'.tgz');
        assert.match(row.integrity,/^sha512-[A-Za-z0-9+/]{86}==$/);
        assert.deepEqual([row.os].flat(),[platform]);
        assert.deepEqual([row.cpu].flat(),[arch]);
        assert.equal(node.packages[name].files,2);
        assert.ok(node.packages[name].size>0);
        assert.match(node.packages[name].sha256,/^[a-f0-9]{64}$/);
    }
    assert.deepEqual(Object.keys(pins).sort(),names.sort());
    assert.deepEqual(Object.keys(node.packages).sort(),names);
    assert.equal(Object.keys(packages).length,7);
    assert.equal(new Set(Object.values(pins)).size,1);
    const version=pins[names[0]];
    assert.ok(isCurrentVerifier(version));
    return version;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
    const version=await inspectPins();
    const cache=await mkdtemp(join(tmpdir(),'legatus portable-'));
    try {
        const exe=await portableVerifier(cache);
        const source=await stat(exe);
        assert.deepEqual(JSON.parse(await run(exe,['-p','JSON.stringify([process.platform,process.arch,process.versions.node])'],{cwd:cache})),
            [process.platform,process.arch,version]);
        assert.equal(await portableVerifier(cache),exe);
        assert.equal((await stat(exe)).ino,source.ino);
        console.log(JSON.stringify({os:process.platform,arch:process.arch,version,host:process.version,cacheReuse:true}));
    } finally {await rm(cache,{recursive:true,force:true,maxRetries:4});}
}
