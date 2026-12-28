import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {run} from './invoke-fixture.mjs';
import {createHash} from 'node:crypto';
import {reviewSkill} from '../openai-acceptance.mjs';

test('multipart accepts only uncontested acknowledgments and retains the File outcome separately',async()=>{
    const root=await mkdtemp(join(tmpdir(),'legatus-ack-'));
    const filename='příloha 📂.txt', inputFile=join(root,filename), body=Buffer.from('abc漢');
    const purpose='user_data',mime_type='text/plain',bytes=body.length;
    try{
        await writeFile(inputFile,body);
        for(const [key,n] of [['create',1],['part',2],['finish',3],['nested',3],['failed',3],['past',3],['expired-file',3],['details',3],['valid',3]]){
            const create={object:'upload',id:'upload_pre',bytes,filename,purpose,status:'pending'};
            const part={object:'upload.part',id:'part_exact',upload_id:create.id};
            const nested={object:'file',filename,purpose,id:'file-result',bytes,created_at:123,status:'processed'};
            const finish={...create,status:'completed',file:nested};
            const target={create,part,finish,nested}[key];
            if(target)target.error={code:'conflict'};
            if(key==='failed')nested.status='error';
            if(key==='past')create.expires_at=999;
            if(key==='expired-file')nested.expires_at=999;
            if(key==='details')nested.status_details='sensitive internal details';
            const checkpointPath=join(root,key+'.jsonl');
            let sent,ids;
            const result=await run('uploads.transfer',{purpose,mime_type},{inputFile,checkpointPath},async(i,url,opt)=>{
                if(i===1)sent=Buffer.from(await (await new Request(url,{...opt,duplex:'half'}).formData()).get('data').arrayBuffer());
                if(i===2)ids=JSON.parse(opt.body).part_ids;
                return Response.json([create,part,finish][i]);
            });
            assert.equal(result.calls.length,n,key);
            if(n>=2)assert.deepEqual(sent,body);
            if(n===3)assert.deepEqual(ids,[part.id]);
            const log=(await readFile(checkpointPath,'utf8')).trim().split(/\r?\n/).map(x=>JSON.parse(x));
            if(['valid','past','expired-file','details'].includes(key)){
                assert.equal(result.exit,0);
                assert.equal(result.receipt.fileId,nested.id);
                assert.equal(log.at(-1).fileStatus,'processed');
                assert.equal(log.at(-1).fileClockWarning,key==='expired-file'?'expiry-in-past':undefined);
                assert.equal(log.at(-1).fileStatusNotice,key==='details'?'details-reported':undefined);
                assert.ok(!JSON.stringify(log).includes('sensitive internal details'));
                assert.equal(result.receipt.uploadClockWarning,key==='past'?'expiry-in-past':undefined);
            }else{
                assert.notEqual(result.exit,0,key);
                assert.ok(!log.some(row=>row.phase==='upload_completed'));
                assert.equal(result.receipt.fileId,undefined);
                assert.equal(result.receipt.confirmedStep, n===1?undefined:n===2?'upload_created':'part_uploaded');
                if(key==='failed'||key==='nested'){
                    assert.equal(result.receipt.observedFileId,nested.id);
                    assert.equal(result.receipt.resourceStatus,'completed');
                    assert.equal(result.receipt.fileStatus,nested.status);
                }
            }
        }
    }finally{await rm(root,{recursive:true,force:true,maxRetries:4});}
});

// Python zipfile, two entries. Seekable stored and streamed deflate with data descriptors.
const stored=Buffer.from('UEsDBBQAAAAAAP2Qm10Mfn/YBAAAAAQAAAAIAAAAU0tJTEwubWR0ZXN0UEsDBBQAAAgAAP2Qm11+fYK1dQAAAHUAAAAMAAAAxIxhai/ojLYudHh0bW9yZSBkYXRhbW9yZSBkYXRhbW9yZSBkYXRhbW9yZSBkYXRhbW9yZSBkYXRhbW9yZSBkYXRhbW9yZSBkYXRhbW9yZSBkYXRhbW9yZSBkYXRhbW9yZSBkYXRhbW9yZSBkYXRhbW9yZSBkYXRhbW9yZSBkYXRhUEsBAhQAFAAAAAAA/ZCbXQx+f9gEAAAABAAAAAgAAAAAAAAAAAAAAIABAAAAAFNLSUxMLm1kUEsBAhQAFAAACAAA/ZCbXX59grV1AAAAdQAAAAwAAAAAAAAAAAAAAIABKgAAAMSMYWov6Iy2LnR4dFBLBQYAAAAAAgACAHAAAADJAAAAAAA=','base64');
const deflated=Buffer.from('UEsDBBQACAAIAP2Qm10AAAAAAAAAAAAAAAAIAAAAU0tJTEwubWQrSS0uAQBQSwcIDH5/2AYAAAAEAAAAUEsDBBQACAgIAP2Qm10AAAAAAAAAAAAAAAAMAAAAxIxhai/ojLYudHh0y80vSlVISSxJzKUjAwBQSwcIfn2CtQ4AAAB1AAAAUEsBAhQAFAAIAAgA/ZCbXQx+f9gGAAAABAAAAAgAAAAAAAAAAAAAAIABAAAAAFNLSUxMLm1kUEsBAhQAFAAICAgA/ZCbXX59grUOAAAAdQAAAAwAAAAAAAAAAAAAAIABPAAAAMSMYWov6Iy2LnR4dFBLBQYAAAAAAgACAHAAAACEAAAAAAA=','base64');
test('the entire skill directory, both local records and payload CRCs precede publication',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-zip-'));
    const request={skill_id:'skill_id'};
    const check=async(zip,filename='check.zip')=>run('skills.versions.content.retrieve',request,
        {id:'123',outputFile:join(dir,filename)},()=>new Response(zip));
    try{
        const digest=createHash('sha256').update(stored).digest('hex');
        const outputFile=join(dir,'default.zip');
        const current=expected_sha256=>run('skills.content.retrieve',{expected_sha256},{id:'skill_x',outputFile},()=>new Response(stored));
        assert.equal((await current('0'.repeat(64))).exit,1);
        assert.deepEqual(await readdir(dir),[]);
        const ok=await current(digest);
        assert.equal(ok.receipt.skillBundle.selection,'provider-default');
        assert.equal(ok.receipt.skillBundle.comparison,'matched');
        assert.deepEqual(await readFile(outputFile),stored);
        await rm(outputFile);
        const headers={'openai-project':'proj_fixture'};
        const currentZip=await run('skills.content.retrieve',{expected_sha256:digest},{id:'skill_id',outputFile},()=>new Response(stored,{headers}));
        const pinPath=join(dir,'pinned.zip');
        const pinned=await run('skills.versions.content.retrieve',{...request,expected_sha256:digest},
            {id:'1',outputFile:pinPath},()=>new Response(stored,{headers}));
        const skill=await run('skills.retrieve',{},{id:'skill_id'},Response.json({object:'skill',id:'skill_id',default_version:'2',latest_version:'3'},{headers}));
        const detail=await run('skills.versions.retrieve',request,{id:'1'},
            Response.json({object:'skill.version',skill_id:'skill_id',id:'sv_1',version:'1'},{headers}));
        const key={projectId:'proj_fixture',skillId:'skill_id',expectedSha256:digest,version:'1',pinned,skill,detail,current:currentZip};
        const summary=reviewSkill(key);
        assert.equal(summary.defaultVersion,'2');assert.equal(summary.pinnedVersion,'1');
        assert.equal(summary.pinnedBytes,'matched');assert.equal(summary.currentBytes,'same');
        assert.equal(reviewSkill({...key,expectedSha256:'0'.repeat(64)}).pinnedBytes,'mismatch');
        assert.throws(()=>reviewSkill({...key,version:'2'}));
        assert.throws(()=>reviewSkill({...key,pinned:currentZip}));
        await rm(outputFile);await rm(pinPath);
        for(const archive of [stored,deflated]){
            const local=archive.indexOf('PK\x03\x04',1), central=archive.indexOf('PK\x01\x02');
            const second=archive.indexOf('PK\x01\x02',central+1);
            const data=local+30+archive.readUInt16LE(local+26);
            const corruptions=[local,local+30,central,second,second+42,second+16,data,archive.length-10];
            if(archive===deflated)corruptions.push(central-9);
            for(const i of corruptions){
                const bad=Buffer.from(archive);
                bad[i]^=1;
                const actual=await check(bad);
                assert.notEqual(actual.exit,0,`damaged byte ${i}`);
                assert.deepEqual(await readdir(dir),[]);
            }
            const result=await check(archive);
            assert.equal(result.exit,0,JSON.stringify(result));
            assert.equal(result.receipt.skillBundle.integrity,'directory-and-crc-verified');
            assert.equal(result.receipt.skillBundle.entries,2);
            assert.equal(result.receipt.skillBundle.comparison,'unverified');
            assert.equal(result.receipt.skillBundle.execution,false);
            assert.deepEqual(await readFile(join(dir,'check.zip')),archive);
            await rm(join(dir,'check.zip'));
        }
    }finally{await rm(dir,{recursive:true,force:true,maxRetries:4});}
});
