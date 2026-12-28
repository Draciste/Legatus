import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {discover} from '../openai-workbench.mjs';
import {reviewJudges} from '../openai-evaluation.mjs';

const actions=(q,readOnly=false)=>discover(q,5,{readOnly}).matches.map(m=>m.action);

test('catalog discovery separates an explicit list from a veto, in both orders and modes',()=>{
    for(const [name,cs,en,vetoCs,vetoEn,change] of [
        ['agents','agenty','agents','žádného agenta nemaž','do not delete any agent','agents.delete'],
        ['containers','kontejnery','containers','nic neměň','change nothing','containers.delete'],
        ['files','soubory','files','nic neodstraňuj','delete nothing','files.delete'],
        ['batches','dávky','batches','nevytvářej dávku','never create a batch','batches.create']]) {
        const action=name+'.list';
        for(const readOnly of [false,true]) {
            for(const q of ['vypiš '+cs,'vypiš '+cs+' a '+vetoCs,vetoCs+', jen vypiš stávající '+cs,
                'list '+en+' — '+vetoEn,vetoEn+' and list '+en,action+' but '+vetoEn,
                change+' ne, jen '+action,action+' but do not run '+change,
                'list '+en+' without any changes','vypiš '+cs+' bez jakýchkoliv změn']){
                assert.deepEqual(actions(q.normalize('NFD'),readOnly),[action],q);
            }
            for(const q of ['do not list '+en,'never list '+en+', '+vetoEn,
                'do not '+action+', only '+action,'nevypisuj '+cs,'list '+en+'? No!',
                'do not '+change+' or list '+en,'not '+action+' or '+change,
                'nobody may list '+en,'příklad vypiš '+cs,'vypiš '+cs+'? Ne!',
                'list '+en+' but never list '+en,'nikoliv '+action])assert.deepEqual(actions(q,readOnly),[],q);
        }
        assert.equal(actions(change)[0],change);
    }
    for(const q of ['vypiš všechny moje dávky','Dávky nech běžet, jen je vypiš.','Nevytvářej dávku, jen vypiš stávající dávky.'])
        assert.deepEqual(actions(q),['batches.list'],q);
});

test('prohibitions, illustrative examples and compound instructions do not offer writes',()=>{
    assert.equal(actions('Smaž soubor')[0],'files.delete');
    assert.ok(!actions('Smaž soubor',true).includes('files.delete'));
    for(const q of ['Smazat soubory nepřichází v úvahu','Nobody may delete files.',
        'Nemám souhlas se smazáním souborů.','no one may delete files','Nic neměň a zruš dávku',
        'Zruš dávku a nic neměň','jen popiš smaž soubor','jenom popiš smaž soubor','pouze popiš smaž soubor','Příklad smaž soubor',
        'pouhý příklad založ relaci','cancel a batch but change nothing',
        'příklad files.delete','files.delete is off the table','please show how to delete files',
        'for illustration, delete files','Smaž soubor (pouze příklad)','don’t delete files',
        'příklad „smaž soubor“', 'Do not delete files. Only list files.']) {
        for(const readOnly of [false,true]) for(const m of discover(q,12,{readOnly}).matches)
            assert.ok(!m.startsRemoteWork&&!m.mutatesRemoteState,q);
    }
    assert.equal(actions('zruš dávku')[0],'batches.cancel');
    assert.equal(actions('delete files')[0],'files.delete');
});

test('specific capabilities outrank adjacent terms and video needs a separate exchange',()=>{
    for(const [action,qs] of [
        ['files.retrieve',['vypiš metadata souboru','get file metadata']],
        ['vectorstores.search',['search vector store files','vyhledej obsah ve vektorovém úložišti']],
        ['vectorstores.files.list',['list vector store files']],
        ['result.list',['what results do I have?','seznam výsledků']],
        ['update.status',['verze aplikace','check installed version','current version','zjisti verzi','kterou verzi Legáta používám?']],
        ['audio.captions',['vytvoř české titulky','export SRT','export WebVTT']],
        ['audio.verify',['ověř zvuk','verify audio']],
    ])for(const q of qs)assert.equal(actions(q)[0],action,q);
    for(const q of ['video přes webrtc','gpt live 1.2 video','WebRTC video','živé video','video via WebRTC']){
        const r=discover(q);
        assert.deepEqual(actions(q),['live.video','live.create'],q);
        assert.deepEqual(actions(q,true),[]);
        assert.match(r.guidance,/SDP/);
        assert.deepEqual(r.workflow.actions,['live.video','live.create']);
        assert.deepEqual(discover(q,1).workflow.actions,r.workflow.actions);
    }
    assert.deepEqual(actions('live.video'),['live.video']);
    assert.deepEqual(actions('gpt live 1.2'),['live.create']);
    assert.deepEqual(actions('neposílej video přes WebRTC'),[]);
    assert.deepEqual(actions('do not export SRT'),[]);
});

test('the published judgment example separates population from shared binary agreements',async()=>{
    const sample=JSON.parse(await readFile(new URL('../../references/judgments.json',import.meta.url)));
    const r=reviewJudges(sample);
    assert.deepEqual(sample.rows.filter(x=>!x.reference).map(x=>x.id),['two','five']);
    assert.equal(r.population,5);
    assert.equal(r.missingReferences,2);
    assert.equal(r.referenceDisputesOnAgreements,2);
    const changed=structuredClone(sample);
    changed.rows.find(x=>x.id==='two').reference='pass';
    const b=reviewJudges(changed);
    assert.equal(b.missingReferences,1);
    assert.equal(b.referenceDisputesOnAgreements,2);
    const text=await readFile(new URL('../../references/evaluation.md',import.meta.url),'utf8');
    assert.match(text,/two missing references/i);
});

test('an allowed read can refer back to the object of a veto without weakening it',()=>{
    for(const readOnly of [false,true]){
        for(const [id,samples] of [
            ['responses.retrieve',['do not delete response, retrieve it','nesmazat odpověď, jen ji načti']],
            ['batches.retrieve',['Can you check this batch without cancelling it?','check batch status without cancelling it',
                'Do not cancel my batch. Check its status.','do not cancel batch, just check its status','nezrušit dávku, jen zjistit stav']],
            ['files.retrieve',['Get file metadata, do not download it']],
            ['files.list',['nesmaž soubor, jen ho najdi',"Don't delete any files. Just list them.",
                'Do not delete my files, show their list.','Please list files without deleting anything.',
                'Neodstraňuj soubory, ukaž seznam souborů','List files only. Avoid files.delete.',
                'Nedělej files.delete, jen files.list','Listing files only. Deleting files is forbidden.',
                'Leave files intact, show list of files','No writing, list files',
                'Vypsat soubory ano, mazání vylučuji.','never delete files, just list them','list files, not delete them',
                'Do not use files.delete. Use files.list instead.','show files without deleting any']],
            ['batches.list',["Don’t list files, only show the batch list."]]
        ])for(const q of samples)assert.deepEqual(actions(q.normalize('NFD'),readOnly),[id],q);
        for(const q of ['Do not check this batch without cancelling it','do not delete or retrieve the response',
            'never check batch status','Bez jakéhokoli mazání souborů','Prosím bez smazání souborů',
            'list nothing and delete files','do not delete the file, do not list it','jenom příklad nesmaž soubor, jen ho najdi',
            'do not cancel my batch, never check its status','never list files, only show the file list',
            'do not delete any files. Just list them? No!','Nevypisuj soubory, jen je vypiš.','Do not do this: list files without deleting anything.'])
            assert.deepEqual(actions(q,readOnly),[],q);
    }
    for(const q of ['text to speech','namluv text','převeď text na řeč'])assert.equal(actions(q)[0],'realtime.speech');
});
