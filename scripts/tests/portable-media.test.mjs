// Real release pins, real workers. No live service or global browser setup.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {chmod,mkdir,lstat,mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {mediaFixture,portableID,portableHome,portablePath,portableMedia,
    portableStatus,compareMediaReads} from '../portable-media.mjs';
import {exportMediaSeed,installPortableMedia} from '../setup-portable-media.mjs';
import {unpackSeed,fetchPinnedMedia} from '../portable-media-source.mjs';
import {checkPortableReports,bindPortable,enginePatch,portableRows,includesPortable} from '../update/portable.mjs';
const exec=promisify(execFile);
const tools=fileURLToPath(new URL('../',import.meta.url));
const root=path.dirname(tools);
const pkg=JSON.parse(await readFile(path.join(tools,'portable-media-lock.json'),'utf8'));
const sha=data=>createHash('sha256').update(data).digest('hex');
const code=code=>error=>error.code===code;
const ff='ffmpeg.wasm',mb='mediabunny';
const setup=path.join(tools,'setup-portable-media.mjs');
const work=async t=>{
    const folder=await mkdtemp(path.join(await realpath(os.tmpdir()),'media-ř-日本-'));
    t.after(()=>rm(folder,{recursive:true,force:true,maxRetries:3}));
    return folder;
};
function override(t,name,value){
    const previous=process.env[name];
    const set=v=>{if(v===undefined)delete process.env[name];else process.env[name]=v;};
    t.after(()=>set(previous));set(value);
}
const launch=async(args,env)=>{
    const {stdout,stderr}=await exec(process.execPath,[setup,...args],{
        env:{...process.env,...env},windowsHide:true,timeout:120000});
    assert.equal(stderr,'');
    return JSON.parse(stdout);
};
const {wav,pcm}=mediaFixture();
// FFmpeg lavfi anullsrc 24000 Hz mono 100 ms, bitexact flac, no metadata padding.
const silence=Buffer.from('ZkxhQwAAACIEAAQAAAALAAANBdwA8AAACWDnCTh7JO6yjCG2DlubZjnvhAAADgYAAABmZm1wZWcAAAAA//inCAB8AAAA/XD/+KcIAXsAAACRCP/4dwgCAV9qAAAAiEE=','base64');

test('Both mandatory media providers decode the exact pinned waveform with scoped subprocesses',async()=>{
    assert.equal(portableID,sha(JSON.stringify(pkg)));
    const files=await portableStatus(),proof=await portableStatus({probe:true});
    assert.equal(proof.ready,true,JSON.stringify(proof));
    assert.deepEqual(files.providers.map(p=>[p.provider,p.name,p.state]),
        [[ff,'@ffmpeg/core','verified-files'],[mb,'mediabunny','verified-files']]);
    assert.deepEqual(proof.providers.map(p=>p.sample.outputSha256),[sha(pcm),sha(pcm)]);
    const receipt=checkPortableReports(files,proof);
    await bindPortable(root,receipt);
    assert.equal(receipt.pack,portableID);
    for(const mutate of [
        p=>p.providers.pop(),p=>p.providers.reverse(),
        p=>p.providers[0].sample.decodedBytes++,p=>p.providers[1].sample.outputSha256=sha(wav),
        p=>p.providers[0].permissions.child=true,p=>p.providers[1].permissions.write=true,
        p=>p.providers[0].engine='0.0.0',p=>p.providers[1].files[0].bytes--,
        p=>p.providers[1].sample.output='unrelated',p=>p.providers[0].permissions.transport='other'
    ]){
        const copy=structuredClone(proof);mutate(copy);
        assert.throws(()=>checkPortableReports(files,copy),code('MEDIA_QUALIFICATION_FAILED'));
    }
    const swapped=structuredClone(receipt);
    swapped.providers[0].files[0].sha256=sha(pcm);
    await assert.rejects(bindPortable(root,swapped),code('MEDIA_QUALIFICATION_FAILED'));
});

test('One-shot worker finishes after flushing the complete binary, JSON and error frames even if the event loop stays busy',async t=>{
    const folder=await work(t);
    const child='portable-media-child.mjs';
    // Standalone repair cannot rely on anything in update/.
    for(const name of [child,'portable-media.mjs','portable-media-lock.json']){
        const original=await readFile(path.join(tools,name),'utf8');
        // Load the real implementation with a test-only exit sentinel. Relying on
        // event-loop quiescence rather than finishing at the last write fails.
        const extra=name===child?"if(!process.execArgv.includes('--single-threaded'))process.exit(71);\nprocess.once('beforeExit',()=>{process.exitCode=72;setImmediate(()=>{});});\n":'';
        await writeFile(path.join(folder,name),extra+original,{flag:'wx'});
    }
    const {portableMedia:run}=await import(pathToFileURL(path.join(folder,'portable-media.mjs')));
    const large=Buffer.concat([wav.subarray(0,44),...Array(256).fill(pcm)]);
    large.writeUInt32LE(large.length-8,4);
    large.writeUInt32LE(large.length-44,40);
    const copy=await run(ff,large,{operation:'derive',extension:'wav',mode:'remux',streamIndices:[0]});
    assert.equal(copy.outputSha256,sha(copy.body));
    assert.deepEqual(copy.body.subarray(-pcm.length*256),large.subarray(44));
    const decoded=await run(mb,wav,{operation:'qualify'});
    assert.equal(decoded.playback.outputSha256,sha(pcm));
    await assert.rejects(run(ff,wav,{operation:'audio',demuxer:'invalid'}),code('MEDIA_REQUEST'));
});

test('A stalled media reader reports its last verified phase without exposing stderr or promoting partial output',async t=>{
    const folder=await work(t);
    const child='portable-media-child.mjs';
    // Standalone repair cannot rely on anything in update/.
    for(const name of [child,'portable-media.mjs','portable-media-lock.json']){
        let source=await readFile(path.join(tools,name),'utf8');
        if(name===child){
            assert.equal(source.split('checkWave(data);').length,2);
            source=source.replace('checkWave(data);',`
                process.stderr.write('do-not-echo\\nmedia-stage:invented\\n');
                process.stdout.write(Buffer.from([0,0,0,34]));
                await new Promise(()=>setInterval(()=>{},100));`);
        }
        await writeFile(path.join(folder,name),source,{flag:'wx'});
    }
    const {portableMedia:run,portableFailure:describe}=await import(pathToFileURL(path.join(folder,'portable-media.mjs')));
    await assert.rejects(run(mb,wav,{operation:'qualify'},{timeoutMs:3000}),error=>{
        assert.equal(error.code,'MEDIA_TOOL_TIMEOUT');
        assert.equal(error.killed,true);
        const summary=describe(error);
        assert.equal(summary.state,'unverified');
        assert.deepEqual(summary.diagnostic,{kind:'media-timeout',provider:mb,lastPhase:'input-verified',
            inputFlushed:true,replyStarted:true,exited:false});
        assert.doesNotMatch(JSON.stringify({error,summary}),/do-not-echo|invented/);
        return true;
    });
});

// Make a real provider open fail. Keep the fixture files intact and exercise
// the public installer, including a lock that appears after staging.
async function checkMediaContention(home,target,seed){
    const fs=(await import('node:fs/promises')).default;
    const {syncBuiltinESMExports}=await import('node:module');
    const original=fs.open,download=globalThis.fetch;
    const other=path.join(portablePath(),pkg.packages[ff].files[0].file);
    const engine=path.join(portablePath(),pkg.packages[ff].files[1].file);
    let sibling=false;
    const before=await lstat(target,{bigint:true});
    let failure='EBUSY',mixed=false,late=false,reads=0,network=0;
    const fail=code=>{throw Object.assign(new Error('Injected media open error'),{code});};
    try{
        fs.open=async(file,...args)=>{
            if(file===other && mixed)fail('ENOENT');
            if(sibling && file===engine)fail(failure);
            if(!sibling && file===target){
                reads++;
                fail(late && reads===1?'ENOENT':failure);
            }
            return original(file,...args);
        };
        syncBuiltinESMExports();
        globalThis.fetch=async()=>{network++;fail('UNEXPECTED_DOWNLOAD');};
        const status=await portableStatus();
        assert.equal(status.ready,false);
        assert.deepEqual(status.providers.map(p=>p.code??p.state),['verified-files','MEDIA_PACK_BUSY']);
        assert.match(status.providers[1].next,/retry/i);
        await assert.rejects(portableMedia(mb,wav,{operation:'inspect'}),code('MEDIA_PACK_BUSY'));
        await assert.rejects(installPortableMedia({offline:true,repair:true}),code('MEDIA_PACK_BUSY'));
        mixed=true;
        await assert.rejects(installPortableMedia({repair:true}),code('MEDIA_PACK_BUSY'));
        assert.equal(network,0);
        for(const [cause,expected] of [['EMFILE','MEDIA_PACK_IO'],['EACCES','MEDIA_PERMISSION']]){
            failure=cause;
            await assert.rejects(installPortableMedia({repair:true,offline:true}),code(expected));
        }
        // A missing wrapper cannot hide an inaccessible Wasm binary in
        // the SAME reader. Both are pinned and shipped together.
        sibling=true;
        for(const [cause,expected] of [['EBUSY','MEDIA_PACK_BUSY'],['EACCES','MEDIA_PERMISSION'],['EIO','MEDIA_PACK_IO']]){
            failure=cause;
            const state=await portableStatus();
            assert.deepEqual(state.providers.map(p=>p.code??p.state),[expected,'verified-files']);
            await assert.rejects(installPortableMedia({repair:true}),code(expected));
            assert.equal(network,0);
        }
        sibling=false;
        mixed=false;failure='EBUSY';late=true;reads=0;
        await assert.rejects(installPortableMedia({repair:true,offline:true,from:seed}),code('MEDIA_PACK_BUSY'));
        assert.equal(reads,2);
        assert.equal(network,0);
    }finally{
        fs.open=original;
        syncBuiltinESMExports();
        globalThis.fetch=download;
    }
    assert.deepEqual(await readdir(home),[portableID]);
    const after=await lstat(target,{bigint:true});
    assert.equal(after.ino,before.ino);
    assert.equal(after.mtimeNs,before.mtimeNs);
    assert.equal((await portableStatus()).ready,true);
}


test('Media setup supports offline sharing, concurrent publication and explicit recovery of a damaged generation',async t=>{
    const base=await work(t),seed=path.join(base,'Přenos 丸.zip'),home=path.join(base,'shared');
    const exported=await exportMediaSeed(seed);
    assert.equal(exported.sha256,sha(await readFile(seed)));
    await assert.rejects(exportMediaSeed(seed),code('EEXIST'));
    const bytes=await readFile(seed),bad=Buffer.from(bytes);
    bad[31]^=1;
    assert.throws(()=>unpackSeed(bad),code('MEDIA_PACK_INTEGRITY'));
    assert.throws(()=>unpackSeed(bytes.subarray(0,-1)),code('MEDIA_PACK_INTEGRITY'));
    assert.throws(()=>unpackSeed(Buffer.concat([bytes,Buffer.from([1])])),code('MEDIA_PACK_INTEGRITY'));
    override(t,'DRACISTE_MEDIA_SEED',undefined);
    override(t,'DRACISTE_MEDIA_HOME',home);
    await assert.rejects(installPortableMedia({offline:true}),code('MEDIA_PACK_MISSING'));
    assert.equal((await portableStatus()).ready,false);
    const [one,two]=await Promise.all([
        launch(['install','--offline','--from',seed],{}),
        launch(['install','--offline'],{DRACISTE_MEDIA_SEED:seed})]);
    assert.deepEqual([one.installation,two.installation].sort(),['installed','reused']);
    assert.equal(one.pack,two.pack);
    assert.deepEqual(await readdir(home),[portableID]);
    assert.equal((await installPortableMedia({offline:true})).installation,'reused');
    const target=path.join(portablePath(),pkg.packages.mediabunny.files[0].file);
    await checkMediaContention(home,target,seed);
    const corrupt=await readFile(target);corrupt[9]^=1;
    await writeFile(target,corrupt);
    const report=await portableStatus();
    assert.equal(report.ready,false);
    assert.deepEqual(report.providers.map(p=>p.code??p.state),['verified-files','MEDIA_PACK_INTEGRITY']);
    await assert.rejects(portableMedia(mb,wav,{operation:'inspect'}),code('MEDIA_PACK_INTEGRITY'));
    await assert.rejects(installPortableMedia({from:seed}),code('MEDIA_PACK_INTEGRITY'));
    const healed=await installPortableMedia({from:seed,repair:true,offline:true});
    assert.equal(healed.installation,'repaired');
    assert.equal(sha(await readFile(path.join(healed.retained,path.basename(target)))),sha(corrupt));
    assert.equal(healed.ready,true);
    const stray=path.join(portablePath(),'other.bin');
    await writeFile(stray,'keep');
    await assert.rejects(installPortableMedia({repair:true}),code('MEDIA_PACK_INTEGRITY'));
    assert.equal(await readFile(stray,'utf8'),'keep');
    if(process.platform!=='win32'){
        // Changing the owner directory must invalidate a previously healthy
        // pack, even if its generation and both file digests are unchanged.
        await chmod(home,0o777);
        const unsafe=e=>e.code==='MEDIA_PACK_INTEGRITY'&&e.message.includes('group and others');
        await assert.rejects(portableMedia(mb,wav,{operation:'inspect'}),unsafe);
        await assert.rejects(installPortableMedia({offline:true,repair:true}),unsafe);
        await chmod(home,0o700);
        assert.equal((await portableStatus()).ready,true);
        await chmod(portablePath(),0o777);
        await assert.rejects(portableMedia(ff,wav,{operation:'inspect'}),code('MEDIA_PACK_INTEGRITY'));
    }
});

test('Portable acquisition checks npm integrity before decompression and refuses extra download routes',async t=>{
    const seen=[];
    // Early Node 22 exposes fetch through a lazy descriptor, not a value.
    const original=Object.getOwnPropertyDescriptor(globalThis,'fetch');
    t.after(()=>Object.defineProperty(globalThis,'fetch',original));
    Object.defineProperty(globalThis,'fetch',{configurable:true,value:async(url,options)=>{
        seen.push([String(url),options.credentials,options.redirect]);
        return new Response('corrupt pinned archive');
    }});
    await assert.rejects(fetchPinnedMedia(),code('MEDIA_PACK_INTEGRITY'));
    assert.deepEqual(seen,[[pkg.packages[ff].url,'omit','error']]);
    assert.throws(()=>portableHome({DRACISTE_MEDIA_HOME:'relative/path'}),code('MEDIA_PACK_PATH'));
    assert.throws(()=>portableHome({DRACISTE_MEDIA_HOME:path.parse(root).root}),code('MEDIA_PACK_PATH'));
    assert.equal(portableHome({},'darwin',root),path.join(root,'Library','Application Support','Draciste','media'));
    assert.equal(portableHome({XDG_DATA_HOME:root},'linux',root),path.join(root,'Draciste','media'));
    assert.equal(portableHome({XDG_DATA_HOME:'relative'},'linux',root),
        path.join(root,'.local','share','Draciste','media'));
    assert.throws(()=>portableHome({DRACISTE_MEDIA_HOME:'',XDG_DATA_HOME:root},'linux',root),code('MEDIA_PACK_PATH'));
    if(process.platform==='win32')
        assert.equal(portableHome({LOCALAPPDATA:root}),path.join(root,'Draciste','media'));
});


test('The host can deny a portable subprocess without falling back or broadening its permissions',async()=>{
    const flag=process.allowedNodeEnvironmentFlags.has('--permission')?'--permission':'--experimental-permission';
    const src=pathToFileURL(path.join(tools,'portable-media.mjs')).href;
    const script=`import {portableMedia,mediaFixture} from ${JSON.stringify(src)};
      try { await portableMedia('mediabunny',mediaFixture().wav,{operation:'inspect'}); }
      catch(e){ console.log(JSON.stringify({code:e.code,child:process.permission.has('child')})); }`;
    const {stdout}=await exec(process.execPath,[flag,'--allow-fs-read='+root,
        '--allow-fs-read='+portablePath(),'--input-type=module','-e',script],
        {windowsHide:true,env:{...process.env,NODE_OPTIONS:''},timeout:60000});
    assert.deepEqual(JSON.parse(stdout),{code:'MEDIA_PERMISSION',child:false});
});

async function checkRelatedSelections(dir,rows) {
    const load=name=>import(pathToFileURL(path.join(tools,'update',name+'.mjs')));
    const {cacheOf}=await load('cli');
    const {inventoryBasis}=await load('inventory');
    const {schedule}=await load('schedule');
    const {mediaEnvironment,portableHome:bootstrapHome}=await load('media-paths');
    assert.equal(portableHome.toString(),bootstrapHome.toString());
    for(const env of [{},{DRACISTE_MEDIA_HOME:dir},{XDG_DATA_HOME:dir}]){
        assert.equal(portableHome(env),bootstrapHome(env));
    }
    for(const resolve of [portableHome,bootstrapHome]){
        assert.throws(()=>resolve({DRACISTE_MEDIA_HOME:''}),code('MEDIA_PACK_PATH'));
    }
    const lower=mediaEnvironment({draciste_media_home:'example',DRACISTE_MEDIA_OTHER:'omit'});
    assert.deepEqual(Object.keys(lower),process.platform==='win32'?['draciste_media_home']:[]);
    const controls=[
        ['LEGATUS_FFMPEG_EXECUTABLE',['FFmpeg']],
        ['LEGATUS_FFPROBE_SHA256',['FFmpeg']],
        ['LEGATUS_UPDATE_PYTHON',['Python','tiktoken']],
        ['TIKTOKEN_CACHE_DIR',['Python','tiktoken']],
        ['LEGATUS_NODE_EXECUTABLE',['openai']]
    ];
    const ctx={root,stateDir:dir,local:'1.0.2'};
    const basis=inventoryBasis(ctx), at=Date.now();
    const sample=name=>({name,owner:'test',installed:'1.2.3',latest:'1.2.4',newer:true,
        presence:'installed',observation:'version-matches',evidence:{state:'verified-sample'}});
    const names=[...new Set(controls.flatMap(([,n])=>n))];
    const value=[...rows,...names.map(sample),sample('unrelated')];
    const put=items=>writeFile(path.join(dir,'cache.json'),JSON.stringify({
        dependencies:{at,checked:at,retryAt:at+60000,rateLimited:true,basis,value:items}}));
    await put(value);
    for(const [key,targets] of controls){
        const prior=process.env[key];
        try{
            process.env[key]=path.join(dir,'other');
            const dep=(await cacheOf(ctx)).dependencies;
            assert.equal(dep.at,0,key);
            assert.equal(dep.retryAt,at+60000);
            assert.equal(dep.rateLimited,true);
            assert.deepEqual(dep.value.filter(row=>row.selectionChanged).map(row=>row.name),targets,key);
            for(const row of dep.value.filter(row=>row.selectionChanged)){
                assert.equal(row.installed,null);
                assert.equal(row.observation,'unverified');
                assert.equal(row.evidence,undefined);
                assert.equal(row.presence,undefined);
            }
            assert.equal(dep.value.at(-1).installed,'1.2.3');
            assert.ok(dep.value.slice(0,3).every(row=>row.installed===row.wanted));
        } finally {
            if(prior===undefined)delete process.env[key];
            else process.env[key]=prior;
        }
    }
    assert.equal((await cacheOf(ctx)).dependencies.at,at);
    const previous=(await cacheOf({...ctx,local:'1.0.1'})).dependencies;
    assert.equal(previous.at,0);
    assert.ok(previous.value.every(row=>!row.installed));
    await put(value.slice(3));
    const legacy=(await cacheOf(ctx)).dependencies;
    assert.equal(legacy.at,0);
    assert.equal(legacy.value.filter(row=>row.owner==='shared media pack'&&row.installed===null).length,3);
    const prior=process.env.DRACISTE_MEDIA_SEED;
    try{
        const file=path.join(dir,'private-seed-name.zip');
        process.env.DRACISTE_MEDIA_SEED=file;
        assert.ok(!JSON.stringify(inventoryBasis(ctx)).includes('private-seed-name.zip'));
        for(const platform of ['darwin','win32','linux']){
            const plan=schedule(ctx,platform);
            assert.ok(plan.mediaEnvironment.some(k=>k.toUpperCase()==='DRACISTE_MEDIA_SEED'));
            assert.ok(!JSON.stringify(plan).includes('private-seed-name.zip'));
        }
    } finally {
        if(prior===undefined)delete process.env.DRACISTE_MEDIA_SEED;
        else process.env.DRACISTE_MEDIA_SEED=prior;
    }
}

// Runtime verification reads JSON on stdout even when the child fails.
async function checkFailureDiagnostics(dir) {
    const {run}=await import('../update/process.mjs');
    const sample=await portableStatus({probe:false});
    assert.equal(sample.ready,true);
    sample.ready=false;
    const secret='private-failure-payload';
    const [first,second]=sample.providers;
    Object.assign(first,{state:'unverified',code:'MEDIA_PACK_BUSY',reason:secret});
    Object.assign(second,{state:'unverified',code:'MEDIA_PACK_MISSING',reason:secret});
    async function fail(probeReport,value,expected=[]){
        const args=['-e','process.stdout.write(process.argv[1]);process.exitCode=1',JSON.stringify(value)];
        await assert.rejects(run(process.execPath,args,{cwd:dir,probeReport}),e=>{
            assert.equal(e.code,'SUBPROCESS_FAILED');
            assert.equal(e.exitCode,1);
            assert.ok(!JSON.stringify([e.message,e.observed]).includes(secret));
            const problems=e.observed?.portableMedia??[];
            assert.deepEqual(problems.map(p=>[p.provider,p.code]),expected);
            if(expected.length)assert.match(e.message,/setup-portable-media\.mjs check/);
            else assert.doesNotMatch(e.message,/:\s*$/);
            return true;
        });
    }
    const issues=[['ffmpeg.wasm','MEDIA_PACK_BUSY'],['mediabunny','MEDIA_PACK_MISSING']];
    await fail('media-check',sample,issues);
    await fail('doctor',{portableMedia:sample},issues);
    await fail(undefined,sample);
    await fail('media-check',{...sample,ready:true});
    await fail('media-check',{...sample,providers:[first,first]});
    await fail('media-check',{...sample,providers:[{...first,code:secret},second]},issues.slice(1));
}

async function checkMediaUpdatePaths(dir,rows) {
    // Capture the actual detached-worker dispatch in a fresh process. Never
    // start a real update or expose the parent's credentials to this probe.
    const code=`
        import assert from 'node:assert/strict';
        import cp from 'node:child_process';
        import {syncBuiltinESMExports} from 'node:module';
        import {pathToFileURL} from 'node:url';
        import path from 'node:path';
        const [tools,dir]=process.argv.slice(1);
        const load=name=>import(pathToFileURL(path.join(tools,'update',name+'.mjs')));
        for(const k of ['CI','LEGATUS_UPDATE_MODE','DEVAIAYE_UPDATE_MODE','NODE_TEST_CONTEXT']) delete process.env[k];
        const expected={DRACISTE_MEDIA_HOME:path.join(dir,'Library 庫'),DRACISTE_MEDIA_SEED:path.join(dir,'Seed č.zip'),
            XDG_DATA_HOME:path.join(dir,'Data')};
        const excluded={DRACISTE_MEDIA_OTHER:'omit',XDG_OTHER_HOME:'omit',OPENAI_API_KEY:'synthetic'};
        Object.assign(process.env,expected,excluded,{LEGATUS_UPDATE_DIR:path.join(dir,'B'),DEVAIAYE_UPDATE_DIR:path.join(dir,'A')});
        const dispatch=[];
        cp.spawn=(exe,args,opts)=>{dispatch.push({args,env:opts.env});return {on(){},unref(){}};};
        syncBuiltinESMExports();
        const {startup}=await load('notice');
        await startup({root:path.dirname(tools),protocol:true});
        assert.equal(dispatch.length,1);
        assert.equal(dispatch[0].args[1],'--background');
        for(const env of [dispatch[0].env,(await load('process')).cleanEnv()]){
            for(const [k,v] of Object.entries(expected))assert.equal(env[k],v,k);
            for(const k of Object.keys(excluded))assert.equal(Object.hasOwn(env,k),false,k);
        }
    `;
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
        /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|HOME|USERPROFILE|LOCALAPPDATA|TEMP|TMP|TMPDIR|LANG)$/i.test(k)));
    await exec(process.execPath,['--input-type=module','-e',code,tools,dir],{env,timeout:30000,windowsHide:true});
    const {cacheOf}=await import(pathToFileURL(path.join(tools,'update','cli.mjs')));
    const ctx={root,stateDir:dir}, now=Date.now();
    const cache=path.join(dir,'cache.json');
    const save=items=>writeFile(cache,JSON.stringify({dependencies:{at:now,checked:now,
        value:[...items,{name:'unrelated',installed:'1.2.3',latest:'1.2.4'}]}}));
    const observe=async()=> (await cacheOf(ctx)).dependencies;
    const marked=rows.map(r=>({...r,localObservedAt:now,presence:'installed',observation:'version-matches',
        relativeToPin:'same',relativeToLatest:'older',matchesPin:true,newer:true}));
    await save(marked);
    const before=await observe();
    assert.equal(before.at,now);
    assert.deepEqual(before.value.slice(0,3).map(r=>r.installed),rows.map(r=>r.wanted));
    const expectStale=async()=>{
        const d=await observe();
        assert.equal(d.at,0);
        assert.equal(d.value.at(-1).installed,'1.2.3');
        assert.equal(d.value.length,4);
        for(const r of d.value.slice(0,3)){
            assert.equal(r.installed,null);
            assert.equal(r.verification,'unverified');
            assert.match(r.diagnostic,/selection changed/i);
            assert.equal(r.matchesPin,null);
            assert.equal(r.relativeToPin,'unknown');
            assert.equal(r.relativeToLatest,'unknown');
            assert.equal(r.presence,undefined);
            assert.equal(r.localObservedAt,undefined);
            assert.equal(r.observation,'unverified');
            assert.equal(r.newer,undefined);
        }
    };
    const prior=process.env.DRACISTE_MEDIA_HOME;
    try{
        process.env.DRACISTE_MEDIA_HOME=path.join(dir,'different library');
        await expectStale();
    } finally {
        if(prior===undefined)delete process.env.DRACISTE_MEDIA_HOME;
        else process.env.DRACISTE_MEDIA_HOME=prior;
    }
    assert.equal((await observe()).at,now);
    // A changed seed alone does not move the installation.
    const seed=process.env.DRACISTE_MEDIA_SEED;
    try{
        process.env.DRACISTE_MEDIA_SEED=path.join(dir,'different-seed.zip');
        assert.equal((await observe()).at,now);
    } finally {
        if(seed===undefined)delete process.env.DRACISTE_MEDIA_SEED;
        else process.env.DRACISTE_MEDIA_SEED=seed;
    }
    await save(rows.map(({selection,...rest})=>rest));
    await expectStale();
    await save(rows.map(r=>({...r,pack:'e'.repeat(64)})));
    await expectStale();
    await save(rows.slice(1));
    const partial=await observe();
    assert.equal(partial.at,0);
    assert.ok(partial.value.filter(r=>r.owner==='shared media pack').every(r=>!r.installed));
    // Replace a missing pack by a partial tree in the very same location.
    try{
        const home=path.join(dir,'fresh');
        process.env.DRACISTE_MEDIA_HOME=home;
        const unavailable=await portableRows(root,async()=>({latest:null}));
        await save(unavailable);
        assert.equal((await observe()).at,now);
        await mkdir(portablePath(),{recursive:true,mode:0o700});
        await expectStale();
        const empty=await portableRows(root,async()=>({latest:null}));
        await save(empty);
        assert.equal((await observe()).at,now);
        await writeFile(path.join(portablePath(),pkg.packages[ff].files[0].file),'damaged');
        await expectStale();
    } finally {
        if(prior===undefined)delete process.env.DRACISTE_MEDIA_HOME;
        else process.env.DRACISTE_MEDIA_HOME=prior;
    }
}

test('Media update signals distinguish the runtime package from upstream maintenance of its embedded engine',async t=>{
    const tags=[{name:'n9.0.10'},{name:'n9.0.5'},{name:'n9.0.55-dev'},{name:'n9.1.1'},{name:'n8.0.5'}];
    assert.equal(enginePatch(tags,'9.0.2'),'9.0.10');
    assert.equal(enginePatch(tags,'8.1.3'),null);
    assert.equal(enginePatch(null,'9.0.2'),null);
    const rows=await portableRows(root,async(url,select,valid)=>{
        if(url.startsWith('https://api.github.com/repos/FFmpeg/FFmpeg/tags?')){
            const v=pkg.packages[ff].engine;
            assert.equal(valid(v),true);
            assert.equal(valid('99.0.0'),false);
            return {latest:select([{name:'n'+v}])};
        }
        const dep=Object.values(pkg.packages).find(item=>url==='https://registry.npmjs.org/'+encodeURIComponent(item.name)+'/latest');
        assert.ok(dep);
        assert.equal(select({name:'other',version:'9.0.1'}),null);
        return {latest:select({name:dep.name,version:'99.0.1'})};
    });
    assert.equal(rows.length,3);
    assert.ok(rows.every(row=>row.pack===portableID&&row.required&&row.installed===row.wanted));
    const dir=await work(t);
    await checkMediaUpdatePaths(dir,rows);
    await checkFailureDiagnostics(dir);
    await checkRelatedSelections(dir,rows);
    assert.deepEqual(rows.map(row=>[row.name,row.latest]),[
        ['@ffmpeg/core','99.0.1'],['mediabunny','99.0.1'],['ffmpeg.wasm engine',pkg.packages[ff].engine]]);
    assert.equal(includesPortable('0.1.43'),false);
    assert.equal(includesPortable('0.1.44'),true);
});

test('Two media parsers agree only on comparable fields observed from the exact same bytes',async()=>{
    const get=p=>portableMedia(p,wav,{operation:'inspect'});
    const primary=await get(ff),second=await get(mb);
    const compare=()=>compareMediaReads(primary,second);
    assert.equal(compare().state,'matched-observations');
    second.info.streams[0].channels=2;
    assert.equal(compare().state,'disagreement');
    assert.equal(compare().differences[0].field,'audio[0].channels');
    second.info.streams[0].channels=1;
    second.info.format.duration=null;
    assert.equal(compare().state,'partial');
    second.inputSha256=sha(pcm);
    assert.throws(compare,code('SOURCE_CHANGED'));
    await assert.rejects(portableMedia(ff,wav,{operation:'inspect',streamIndices:[1]}),code('MEDIA_STREAM_ABSENT'));
    await assert.rejects(portableMedia(ff,wav,{operation:'derive',streamIndices:[0],mode:'remux',extension:'m3u8'}),code('MEDIA_REQUEST'));
    await assert.rejects(portableMedia(ff,wav,{operation:'inspect',logBytes:15}),code('ERR_CHILD_PROCESS_STDIO_MAXBUFFER'));
    await assert.rejects(portableMedia(ff,wav,{operation:'audio',demuxer:'wav',outputBytes:64}),code('MEDIA_DERIVATIVE_LIMIT'));
    await assert.rejects(portableMedia(ff,wav.subarray(0,-2),{operation:'inspect'}),code('MEDIA_TRUNCATED'));
    await assert.rejects(portableMedia(mb,wav.subarray(0,-2),{operation:'inspect'}),code('MEDIA_TRUNCATED'));
    await assert.rejects(portableMedia(mb,wav,{operation:'derive'}),code('MEDIA_FEATURE_UNAVAILABLE'));
    await assert.rejects(portableMedia('auto',wav,{operation:'inspect'}),code('MEDIA_PROVIDER'));
    await assert.rejects(portableMedia(ff,Buffer.alloc(0),{operation:'inspect'}),code('MEDIA_INPUT_LIMIT'));
    const control=await portableMedia(ff,silence,{operation:'audio',demuxer:'flac'});
    assert.equal(control.playback.outputSha256,sha(Buffer.alloc(4800)));
    const wrong=Buffer.from(silence);wrong[wrong.length-1]^=1;
    await assert.rejects(portableMedia(ff,wrong,{operation:'audio',demuxer:'flac'}),code('MEDIA_DECODE_FAILED'));
});


import {verifyAudio,comparePcmSpan} from '../openai-audio-check.mjs';
test('The speech consumer can choose either reader directly and auto only when the native binary is absent',async t=>{
    const folder=await work(t),file=path.join(folder,'Zvuk.wav');
    await writeFile(file,wav);
    override(t,'LEGATUS_FFMPEG_SHA256',undefined);
    override(t,'LEGATUS_FFMPEG_EXECUTABLE',undefined);
    override(t,'PATH',folder);
    const input={file,sha256:sha(wav),format:'wav',crossCheck:true,decode:true};
    for(const provider of [ff,mb,'auto']){
        const result=await verifyAudio({...input,provider});
        assert.equal(result.state,'decoded',JSON.stringify(result));
        assert.equal(result.route.provider,provider==='auto'?ff:provider);
        assert.equal(result.playback.outputSha256,sha(pcm));
        assert.equal(result.crossCheck.state,'matched-observations');
        assert.equal(result.contentVerified,false);
    }
    const meta=await verifyAudio({...input,provider:mb,decode:false});
    assert.equal(meta.state,'structure-only');
    assert.equal(meta.inspection.info.streams[0].codec_name,'pcm_s16le');
    assert.equal(meta.playback.state,'not-requested');
    const without=await verifyAudio({...input,provider:'native'});
    assert.equal(without.route.provider,'native');
    assert.equal(without.state,'review');
    override(t,'LEGATUS_FFMPEG_EXECUTABLE',path.join(folder,'missing'));
    const denied=await verifyAudio({...input,provider:'auto'});
    assert.equal(denied.route.provider,'native');
    assert.equal(denied.state,'review');
    assert.equal(denied.crossCheck.state,'not-run');
    const explicit=await verifyAudio({...input,provider:ff});
    assert.equal(explicit.playback.outputSha256,sha(pcm));
    await assert.rejects(verifyAudio({...input,sha256:sha(pcm),provider:ff}),/digest mismatch/i);
    await assert.rejects(verifyAudio({...input,provider:'other'}),/provider/);
    await assert.rejects(verifyAudio({...input,provider:mb,format:'mp3'}),/Incomplete|invalid|MP3/i);
});

test('Audio structure, selected decode, independent read and raw PCM limitations remain separate',async t=>{
    const dir=await work(t),file=path.join(dir,'speech.flac');
    await writeFile(file,silence);
    const input={file,format:'flac',decode:true,crossCheck:true};
    const primary=await verifyAudio({...input,provider:ff});
    assert.equal(primary.playback.outputSha256,sha(Buffer.alloc(4800)));
    const limited=await verifyAudio({...input,provider:mb});
    assert.equal(limited.state,'review');
    assert.equal(limited.playback.code,'MEDIA_FEATURE_UNAVAILABLE');
    const bad=Buffer.from(silence);bad[bad.length-1]^=1;
    await writeFile(file,bad);
    const blocked=await verifyAudio({...input,provider:ff});
    assert.equal(blocked.state,'review');
    assert.equal(blocked.playback.code,'MEDIA_DECODE_FAILED');
    assert.equal(blocked.crossCheck.state,'not-run');
    const raw=path.join(dir,'speech.pcm');
    await writeFile(raw,pcm);
    const pcmResult=await verifyAudio({...input,file:raw,format:'pcm',provider:ff});
    assert.equal(pcmResult.playback.outputSha256,sha(pcm));
    assert.equal(pcmResult.crossCheck.reason,'raw-pcm-has-no-container');
    assert.equal(pcmResult.state,'review');
});

test('O123 PCM length comparison distinguishes padding, rounding and missing samples',()=>{
    const row={state:'decoded',output:'24kHz-mono-s16le',decodedBytes:99562,outputSha256:sha(pcm)};
    const pipe={...row,decodedBytes:100362,outputSha256:sha(wav)};
    const comparison=comparePcmSpan(pipe,row);
    assert.equal(comparison.state,'different-length');
    assert.equal(comparison.deltaSamples,400);
    const rounding=comparePcmSpan({...pipe,decodedBytes:99562},row);
    assert.equal(rounding.state,'same-length');
    assert.equal(rounding.sameDigest,false);
    for(const bad of [{decodedBytes:0},{decodedBytes:99561},{output:'other'},{outputSha256:null},{state:'failed'}])
        assert.equal(comparePcmSpan(row,{...row,...bad}).state,'unverified');
});
