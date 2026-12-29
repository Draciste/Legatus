import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {compactCatalog,discover} from '../openai-workbench.mjs';

const cases=JSON.parse(readFileSync(new URL('discovery-scenarios.json',import.meta.url)));
test('The multilingual intent matrix covers Unicode boundaries, incompatible routes and query direction',()=>{
    assert.equal(cases.length,130);
    for(const [text,expected] of cases){
        const repeated=/^(\d+) times (\d+)$/.exec(text);
        const query=repeated?String.fromCodePoint(Number(repeated[1])).repeat(Number(repeated[2])):text;
        if(expected==='invalid'){
            assert.throws(()=>discover(query),/nonempty/);
            continue;
        }
        const probe=discover(query);
        assert.equal(probe.matches[0]?.action??'-',expected,text);
        assert.deepEqual(discover(query.normalize('NFD')).matches,probe.matches);
        const safe=discover(query,5,{readOnly:true});
        assert.ok(safe.matches.every(m=>!m.startsRemoteWork&&!m.mutatesRemoteState));
    }
    for(const [q,wrong] of [['číst obsah souboru','files.create'],['přečti soubor','responses.create'],
        ['připoj soubor','files.content'],['kolik mám kreditů','estimate'],['ceny tokenů','funding'],
        ['zastavit úlohu','responses.delete'],['transcribe audio','realtime.speech'],['text to speech','audio.transcriptions.create']]){
        assert.ok(!discover(q).matches.some(m=>m.action===wrong),q);
    }
    for(const q of ['nepřipojuj soubor','do not upload a file','nespouštěj úlohy na pozadí','stop before files.create','no upload file']){
        assert.ok(!discover(q).matches.some(m=>m.mutatesRemoteState||m.startsRemoteWork),q);
    }
});

test('Every discovery ID resolves in all public spellings and a question is informational',()=>{
    for(const {action} of compactCatalog()){
        for(const q of [action,action.toUpperCase(),action.replaceAll('.','-'),action.replaceAll('.','_'),action+'?',action+'？']){
            const out=discover(q,1),row=out.matches[0];
            assert.equal(row?.action,action,q);
            assert.ok(typeof row.summary==='string'&&row.summary.length>3,q);
            assert.ok(existsSync(new URL('../../'+row.reference,import.meta.url)),q);
            assert.equal(out.dispatch,false);
            if(/[?？]$/.test(q)){
                assert.equal(row.documentationOnly,true,q);
                assert.equal(row.example,undefined);
            }
        }
        assert.notEqual(discover(action+'.unrelated').matches[0]?.matchReason,'id');
    }
});
