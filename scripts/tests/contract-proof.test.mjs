import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {discover} from '../openai-workbench.mjs';
import {verifyEvidence} from '../qualification-evidence.mjs';
import {integrationSkip} from '../test-qualification.mjs';
import {compareInterfaces} from '../qualification-interfaces.mjs';

test('same consumer questions agree across module API, CLI, PowerShell and fresh MCP',{skip:integrationSkip()},t=>{
    const report=compareInterfaces();
    assert.ok(report.actions>=100&&report.probes===27);
    t.diagnostic(JSON.stringify(report));
});

test('reviewed suites and substantive Battleground variants survive independent deletion controls',()=>{
    assert.equal(verifyEvidence().scenarioCount,130);
    const load=name=>readFileSync(new URL('../../'+name,import.meta.url),'utf8').replace(/\r\n/g,'\n');
    for(const pattern of [/^\| O\d\d .*$/gm,/^\| S40 .*$/m,/^\| S39a .*$/m,/^\| O11 .*$/m,/^\| O30 .*$/m,/^\| O36 .*$/m,/^\| O41 .*$/m,/^\| O50 .*$/m,/^\| O63 .*$/m,/^\| O68 .*$/m,/^\| O69 .*$/m])
        assert.throws(()=>verifyEvidence(f=>f.endsWith('battlegrounds.md')?load(f).replace(pattern,'| S39a | | |'):load(f)),/scenario/i);
    assert.throws(()=>verifyEvidence(f=>f.endsWith('battlegrounds.md')?load(f).replace(/^\| O\d\d .*$/gm,''):load(f)),/scenario/i);
    // Simulate losing one decisive check while retaining its siblings, name, and case count.
    assert.throws(()=>verifyEvidence(f=>f.endsWith('repair-033.test.mjs')?
        load(f).replace(/^.*review\.invocation\.request\.agent_id.*$/m,''):load(f)),/review changed/i);
    assert.throws(()=>verifyEvidence(f=>f.endsWith('battlegrounds.md')?
        load(f).replace('Hold inputs fixed','Change every input'):load(f)),/S39/);
});

test('public task vocabulary puts the intended operation first and keeps read and negative intent separate',()=>{
    const cases=JSON.parse(readFileSync(new URL('discovery-intent.json',import.meta.url)));
    assert.equal(cases.length,47);
    for(const [text,expected] of cases){
        assert.equal(discover(text).matches[0]?.action,expected,text);
        const q=text.normalize('NFD')+'?';
        if(['responses.pilot','batch.plan'].includes(text))assert.equal(discover(q).matches.length,0,q);
        else assert.equal(discover(q).matches[0]?.action,expected,q);
    }
    for(const q of ["I would rather you didn't delete files",'Cancel batch is off limits','Zrušit dávku nedovolím','File delete disabled','cancel batch disabled','Zrušit dávku nemusíš',
        'Can I undo delete file?','Pouze ukaž, jak smazat soubor']){
        for(const m of discover(q).matches)assert.ok(!m.mutatesRemoteState&&!m.startsRemoteWork,q);
    }
    for(const [q,action] of [['bez mazání vypiš soubory','files.list'],['bez nahrávání vypiš soubory','files.list'],
        ['count tokens without a model run','responses.inputtokens'],['get response without deleting','responses.retrieve'],
        ['files.list, nikoliv files.delete','files.list'],['files.list?','files.list'],['How much API credit is left?','funding'],
        ['Kolik bajtů má soubor?','files.retrieve'],['How large is the file?','files.retrieve'],
        ['Verify API balance','funding'],['billing balance','funding'],['remaining api credit','funding']]){
        for(const readOnly of [false,true])assert.equal(discover(q,5,{readOnly}).matches[0]?.action,action,q);
    }
    for(const [action,phrases] of Object.entries({
        'agent.prepare':['Připrav jen návrh kontroly PR','prepare a pull request review'],
        'agent.review':['diagnostikuj běh CI','zkontroluj pull request na GitHubu','start a review with agent.review',
            'review a GitHub pull request and retrieve the agent report'],
        'recipes.watch':['sleduj modely v receptech','monitor model retirements'],
        'remote.recover':['check remote task status','recover response by ID','převezmi výsledek vzdálené odpovědi'],
        'daybreak.access':['Ověř přístup k Daybreak'],
        'funding.scan':['detekuj budoucí podporu čtení zůstatku']
    }))for(const phrase of phrases){
        assert.equal(discover(phrase.normalize('NFD')).matches[0]?.action,action,phrase);
        if(['remote.recover','agent.review','recipes.watch'].includes(action))
            assert.equal(discover(phrase,5,{readOnly:true}).matches.length,0);
        for(const m of discover('never '+phrase).matches)assert.ok(!m.mutatesRemoteState&&!m.startsRemoteWork);
    }
    for(const action of ['live.video','recipes.watch','agent.review','webhook.reconcile','remote.recover']){
        assert.equal(discover(action).matches[0]?.action,action);
        assert.equal(discover(action,5,{readOnly:true}).matches.length,0);
    }
});
