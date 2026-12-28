import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {hash,recover} from '../openai-recovery.mjs';

test('Receipt compaction reconciles one immutable decision and never replays the operation',async t=>{
    const project='proj_test',resourceId='resp_test';
    const root=await fs.mkdtemp(path.join(tmpdir(),'legatus-ž-'));
    const rename=fs.rename;
    t.after(()=>fs.rm(root,{force:true,recursive:true}));
    for(const mode of ['sharing','busy','published-by-peer','changed','changed-records','permanent','disk-full']){
        const dir=path.join(root,mode);
        let attempts=0,calls=0;
        const client={responses:{retrieve:id=>({asResponse:async()=>{
            assert.equal(id,resourceId);calls++;
            return Response.json({object:'response',id,status:'completed',model:'gpt-6-sol',
                output:[{id:'m_ok',role:'assistant',type:'message',status:'completed',content:[{type:'output_text',text:'OK'}]}]});
        }})}};
        fs.rename=async(src,dst)=>{
            assert.equal(path.dirname(src),path.join(dir,'.transactions'));
            assert.equal(path.dirname(dst),path.dirname(src));
            attempts++;
            if(mode==='published-by-peer')await fs.copyFile(src,dst);
            if(mode.startsWith('changed')){
                const other=JSON.parse(await fs.readFile(dst,'utf8'));
                if(mode==='changed') other.digest='b'.repeat(64);
                else other.records[0].value.id='resp_other';
                await fs.writeFile(dst,JSON.stringify(other));
            }
            if(['sharing','busy'].includes(mode)&&attempts>2)return rename(src,dst);
            throw Object.assign(Error('test scope'),{code:mode==='busy'?'EBUSY':mode==='disk-full'?'ENOSPC':'EPERM'});
        };
        syncBuiltinESMExports();
        try{
            const value=recover({project,resourceId},client,dir);
            if(mode.startsWith('changed')) await assert.rejects(value,{code:'HANDOFF_CONFLICT'});
            else if(['permanent','disk-full'].includes(mode)){
                await assert.rejects(value,err=>err.code==='HANDOFF_PENDING'&&/Do not resubmit/.test(err.message));
            } else assert.equal((await value).handoff.first,true);
        }finally{fs.rename=rename;syncBuiltinESMExports();}
        assert.equal(calls,1);
        assert.equal(attempts,mode==='permanent'?6:['sharing','busy'].includes(mode)?3:1);
        const ledger=path.join(dir,'.transactions'), files=await fs.readdir(ledger);
        assert.deepEqual(files,[hash(['commit',1])+'.json']);
        const row=JSON.parse(await fs.readFile(path.join(ledger,files[0]),'utf8'));
        if(mode==='changed')assert.equal(row.digest,'b'.repeat(64));
        if(mode==='changed-records')assert.equal(row.records[0].value.id,'resp_other');
        if(!mode.startsWith('changed')){
            const saved=await recover({project,resourceId},client,dir);
            assert.equal(saved.handoff.first,false);
            assert.equal(saved.handoff.acknowledged,false);
            assert.equal(JSON.parse(await fs.readFile(path.join(ledger,files[0]),'utf8')).done,true);
        }
    }
});
