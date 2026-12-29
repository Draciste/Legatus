import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile, lstat, writeFile, rename} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {inspectFileIdentity, requireIdentity} from '../file-identity.mjs';
import {cleanupQualification} from '../openai-runtime-qualification.mjs';
import {discardStagedArtifact, openStagedArtifact, pinPublicationTarget} from '../publish-openai-file.mjs';
import {checkModernReply} from '../update/process.mjs';

function simulate(kind) {
    let calls=0;
    function snapshot({bigint},handle=false) {
        const value=x=>bigint?BigInt(x):Number(x);
        const changed=kind==='swap' && bigint && handle && ++calls>1;
        return {isFile:()=>true,ino:value(changed?9007199254740993n:9007199254740992n),
            dev:value(!handle && kind==='zero'?0:41),size:value(19)};
    }
    return {
        lstat:async (_,o)=>snapshot(o),stat:async (_,o)=>snapshot(o),
        open:async()=>({stat:async o=>snapshot(o,true),close:async()=>{
            if(kind==='close')throw Object.assign(Error(),{code:'EIO'});
        }})
    };
}

test('Runtime diagnostic distinguishes path device zero from replacement beyond numeric precision and failed cleanup',async()=>{
    for (const [kind,state] of [['zero','path-device-zero'],['normal','consistent'],['swap','inconsistent'],['close','unverified']]) {
        const result=await inspectFileIdentity('private-identifier','output',{io:simulate(kind)});
        assert.equal(result.state,state);
        assert.equal(result.observations.bigint.length,3);
        assert.ok(!JSON.stringify(result).includes('private-identifier'));
        if(kind==='close')assert.equal(result.cleanupCode,'EIO');
        if(kind==='swap') {
            assert.ok(result.observations.number.every(x=>x.inode));
            assert.ok(result.observations.bigint.some(x=>!x.inode));
        }
        if(kind==='normal')assert.equal(requireIdentity(result),result);
        else assert.throws(()=>requireIdentity(result),e=>e.code==='RUNTIME_FILE_IDENTITY' && e.observed===result);
    }
    const absent=await inspectFileIdentity('missing','unavailable',{io:{lstat:async()=>{throw Object.assign(Error(),{code:'EACCES'});}}});
    assert.equal(absent.state,'unverified');
    assert.equal(absent.code,'EACCES');
});

test('The actual output directory retains a replacement at a Unicode path even with the same length',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-identity-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const target=await pinPublicationTarget(join(dir,'output'));
    for (const name of ['část','漢字','ملف','.temporary']) {
        const file=join(target.parent,name);
        const handle=await openStagedArtifact(file,'wx',target);
        let info;
        try { await handle.writeFile('A');info=await handle.stat({bigint:true}); }
        finally { await handle.close(); }
        await rename(file,file+'.first');
        await writeFile(file,'B',{flag:'wx'});
        assert.equal((await lstat(file,{bigint:true})).size,info.size);
        assert.equal(await discardStagedArtifact(file,info,target),false);
        assert.equal(await readFile(file,'utf8'),'B');
        assert.equal(await discardStagedArtifact(file+'.first',info,target),true);
    }
});

test('Qualification preserves the first error and independently reports all secondary cleanup failures',async()=>{
    const primary=Object.assign(Error('original failure'),{code:'RUNTIME_FILE_IDENTITY'});
    const code=code=>{throw Object.assign(Error(),{code});};
    const io={unlink:async name=>code(name),rmdir:async()=>code('ENOTEMPTY')};
    await cleanupQualification(primary,'dir',['EACCES','ENOENT','EBUSY'],io);
    assert.equal(primary.code,'RUNTIME_FILE_IDENTITY');
    assert.deepEqual(primary.qualificationCleanup.map(c=>c.code),['EACCES','EBUSY','ENOTEMPTY']);
    await assert.rejects(cleanupQualification(null,'dir',[],io),e=>e.qualificationCleanup?.[0]?.code==='ENOTEMPTY');
});

test('Qualification never discards changed files, an unexpected rejected output or a redirected directory',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-cleanup-'));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
    const target=await pinPublicationTarget(join(dir,'fixture'));
    const path=target.destination, other=join(target.parent,'invalid.svg');
    await writeFile(path,'x',{flag:'wx'});
    const identity=await lstat(path,{bigint:true});
    await rename(path,path+'.original');
    await writeFile(path,'y',{flag:'wx'});
    await writeFile(other,'unexpected',{flag:'wx'});
    const primary=Error('retain');
    await cleanupQualification(primary,target,[{path,identity}]);
    assert.deepEqual(primary.qualificationCleanup.map(x=>x.code),['FIXTURE_UNVERIFIED','ENOTEMPTY']);
    assert.equal(await readFile(path,'utf8'),'y');
    assert.equal(await readFile(other,'utf8'),'unexpected');
    await rename(target.parent,target.parent+'-first');
    t.after(()=>rm(target.parent+'-first',{recursive:true,force:true,maxRetries:3}));
    const {mkdir}=await import('node:fs/promises');
    await mkdir(target.parent);
    await assert.rejects(cleanupQualification(null,target,[]),e=>e.qualificationCleanup[0].code==='ARTIFACT_DIRECTORY_UNVERIFIED');
    assert.ok((await lstat(target.parent)).isDirectory());
});

test('The release consumer rejects incorrect cache policy, stale server, wrong schema and cached calls independently',()=>{
    const version='0.1.42';
    const meta={'io.modelcontextprotocol/serverInfo':{name:'legatus-mcp',version}};
    const schemas=new Map([['update_status',{type:'object'}]]);
    const envelope={resultType:'complete',_meta:meta};
    const cache={ttlMs:0,cacheScope:'private'};
    const valid=[
        {...envelope,...cache,supportedVersions:['2026-07-28'],capabilities:{tools:{}}},
        {...envelope,...cache,tools:[{name:'update_status',inputSchema:{type:'object'}}]},
        {...envelope,content:[{type:'text',text:JSON.stringify({product:'Legatus',installed:version,clientObservation:{version}})}]}
    ];
    for (const [i,row] of valid.entries()) {
        const verify=result=>checkModernReply({jsonrpc:'2.0',id:i+1,result},i+1,version,schemas);
        verify(row);
        const bad={...row,_meta:{'io.modelcontextprotocol/serverInfo':{name:'legatus-mcp',version:'0.1.41'}}};
        assert.throws(()=>verify(bad),{code:'MCP_MODERN_IDENTITY'});
        if (i<2) for(const edit of [{ttlMs:undefined},{cacheScope:undefined},{ttlMs:null},{ttlMs:false},{ttlMs:-1},
            {ttlMs:'0'},{ttlMs:1},{cacheScope:'public'},{cacheScope:'personal'}]){
            assert.throws(()=>verify({...row,...edit}),{code:'MCP_MODERN_CACHE'});
        }
        if (i===0) assert.throws(()=>verify({...row,supportedVersions:[]}),{code:'MCP_MODERN_DISCOVERY'});
        if (i===1) assert.throws(()=>verify({...row,tools:[{name:'update_status',inputSchema:{type:'string'}}]}),{code:'MCP_MODERN_TOOLS'});
        if (i===2) {
            assert.throws(()=>verify({...row,...cache}),{code:'MCP_MODERN_CACHE'});
            assert.throws(()=>verify({...row,content:[]}),{code:'MCP_MODERN_STATUS'});
        }
        verify(row);
    }
});
