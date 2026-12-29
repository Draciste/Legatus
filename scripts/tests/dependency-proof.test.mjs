import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, mkdir, writeFile, rm, readFile, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chooseNpm, packages, supports} from '../npm-host.mjs';
import {inspectPins} from '../qualification-portable.mjs';
import {boundAssets,boundStatement} from '../update/verify.mjs';
import {digest} from '../update/core.mjs';
import {product} from '../update/product.mjs';

test('npm selection evaluates the actual engine declarations and rejects an impossible pair',async t=>{
    const floors=[['^18.17.0 || >=20.5.0','20.5.0','20.4.99'],
        ['^20.17.0 || >=22.9.0','22.9.0','22.8.99'],
        ['^22.22.2 || ^24.15.0 || >=26.0.0','22.22.2','22.22.1'],
        ['^22.22.2 || ^24.15.0 || >=26.0.0','24.15.0','24.14.99']];
    for(const [engine,floor,below] of floors){
        assert.equal(supports(engine,floor),true);
        assert.equal(supports(engine,below),false);
    }
    assert.equal(supports(floors[3][0],'25.0.0'),false);
    assert.equal(supports(floors[3][0],'27.0.0'),true);
    assert.equal(supports(floors[3][0],'26.0.0-rc.3'),null);
    assert.equal(supports('>=21 <27','20.0.0'),null);
    const dir=await realpath(await mkdtemp(join(tmpdir(),'legatus npm Ω-')));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    for(const [name,engine] of [['old','^20.17.0'],['match','>=22.0.0'],['unknown','*']]){
        const module=join(dir,name,'node_modules/npm');
        await mkdir(join(module,'bin'),{recursive:true});
        await writeFile(join(module,'package.json'),JSON.stringify({name:'npm',version:'11.0.0',engines:{node:engine}}));
        await writeFile(join(module,'bin/npm-cli.js'),'throw Error("passive inventory executed the CLI");');
    }
    const fail=join(dir,'old'), good=join(dir,'match'), opaque=join(dir,'unknown');
    const seen=[];
    for await(const pkg of packages([fail,fail,'./match']))seen.push(pkg.version);
    assert.deepEqual(seen,['11.0.0']);
    await assert.rejects(chooseNpm(process.execPath,[fail]),{code:'NPM_HOST_UNAVAILABLE'});
    assert.equal((await chooseNpm(process.execPath,[opaque])).paired,null);
    const selected=await chooseNpm(process.execPath,[fail,opaque,good]);
    assert.equal(selected.script,join(good,'node_modules/npm/bin/npm-cli.js'));
    assert.equal(selected.nodeVersion,process.versions.node);
    assert.equal(selected.paired,true);
});

test('release qualification detects stale verifier inventories and damaged dependency identity',async()=>{
    const read=name=>readFile(new URL('../update/'+name,import.meta.url));
    const meta=JSON.parse(await read('verifier-files.json'));
    const lock=JSON.parse(await read('package-lock.json'));
    const pkg=JSON.parse(await read('package.json'));
    const tryPins=(inf,entries=lock,manifest=pkg)=>{
        const local=structuredClone(inf);
        const replacements={'package-lock.json':Buffer.from(JSON.stringify(entries)),
            'package.json':Buffer.from(JSON.stringify(manifest))};
        local.libraries.lock=digest(replacements['package-lock.json']);
        local.libraries.manifest=digest(replacements['package.json']);
        replacements['verifier-files.json']=Buffer.from(JSON.stringify(local));
        return inspectPins(name=>replacements[name]??read(name));
    };
    assert.equal(await tryPins(meta),await inspectPins());
    for(const part of ['package-lock.json','package.json']){
        await assert.rejects(inspectPins(async name=>name===part?Buffer.concat([await read(name),Buffer.from(' ')]):read(name)),
            /Stale verifier/);
    }
    for(const name of Object.keys(meta.libraries.packages)){
        const missing=structuredClone(meta);
        delete missing.libraries.packages[name];
        await assert.rejects(tryPins(missing),{code:'ERR_ASSERTION'});
        const other=structuredClone(lock);
        other.packages['node_modules/'+name].resolved='https://registry.npmjs.org/other/-/other-1.0.0.tgz';
        await assert.rejects(tryPins(meta,other),{code:'ERR_ASSERTION'});
    }
    const nested=structuredClone(lock);
    nested.packages['node_modules/ajv/node_modules/fast-uri']=nested.packages['node_modules/fast-uri'];
    await assert.rejects(tryPins(meta,nested),{code:'ERR_ASSERTION'});
    const drift=structuredClone(pkg);
    drift.dependencies.ajv='99.0.0';
    await assert.rejects(tryPins(meta,lock,drift),{code:'ERR_ASSERTION'});
});

test('the immutable release binds the SBOM without installing it and preserves earlier releases',()=>{
    for(const version of ['0.1.41','0.1.42','1.0.0']){
        const tag='v'+version, release={version,tag,id:55}, prefix='Legatus-'+tag;
        const names=[prefix+'.zip',prefix+'.manifest.json'], signed=version==='0.1.41' ?
            names:[...names,prefix+'.sbom.zip','SHA256SUMS'];
        const files=signed.map(name=>({name,digest:'sha256:'+digest(name),state:'uploaded'}));
        const values=boundAssets(release,files);
        assert.deepEqual(values.names,names);
        assert.deepEqual(Object.keys(values.hashes),signed);
        const pkg='pkg:github/'+product.repo+'@'+tag, sha='c'.repeat(40);
        const stmt={_type:'https://in-toto.io/Statement/v1',
            predicateType:'https://in-toto.io/attestation/release/v0.2',
            predicate:{repository:product.repo,repositoryId:product.id,databaseId:55,tag,purl:pkg},
            subject:[{uri:pkg,digest:{sha1:sha}},...signed.map(name=>({name,digest:{sha256:digest(name)}}))]};
        boundStatement(stmt,release,sha,values.hashes);
        for(const file of files){
            assert.throws(()=>boundAssets(release,files.filter(x=>x!==file)),/Missing immutable asset/);
            assert.throws(()=>boundAssets(release,[...files,file]),/Missing immutable asset/);
            const wrong=boundAssets(release,files.map(x=>x===file?{...x,digest:'sha256:'+digest('changed')}:x));
            assert.throws(()=>boundStatement(stmt,release,sha,wrong.hashes),/not uniquely bound/);
        }
    }
});
