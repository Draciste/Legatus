import test from 'node:test';
import assert from 'node:assert/strict';
import {previewAutomation} from '../openai-schedule.mjs';
import {compactCatalog,discover} from '../openai-workbench.mjs';
const ts=s=>Date.parse(s+'T12:00:00Z')/1000;
const target={type:'existing_session',session_id:'sess_a',instructions:'Review.'};
const id='auto_a',before={object:'agent.automation',id,type:'periodic',status:'active',
    name:'A',target,expression:'30 2 * * *',timezone:'Europe/Prague'};
test('Preview distinguishes northern and southern wall-time gaps and folds without claiming provider policy',()=>{
    for(const [zone,gap,last,fold] of [
        ['Europe/Prague','2026-03-28','2026-03-30','2026-10-24'],
        ['Australia/Sydney','2026-10-03','2026-10-05','2026-04-04']
    ]){
        const preview=t=>previewAutomation({action:'automations.create',now:ts(t),request:{type:'periodic',
            name:'a',target,expression:before.expression,timezone:zone}});
        const shifted=preview(gap),repeated=preview(fold);
        assert.equal(shifted.skippedWallTimes,1);
        assert.equal(shifted.next[0].local,last+'T02:30');
        assert.equal(repeated.next[0].local,repeated.next[1].local);
        assert.equal(repeated.next[1].unix-repeated.next[0].unix,3600);
        assert.equal(repeated.repeatedWallTimes,1);
        assert.equal(repeated.providerDstPolicy,'unverified');
    }
});
test('Automation preview distinguishes description, reactivation, delivery and session outcome',()=>{
    const now=ts('2026-12-27'),preview=(name,p={})=>previewAutomation({action:'automations.'+name,now,id,before,...p});
    const note=preview('update',{request:{name:'B'}});
    assert.equal(note.changed.descriptionOnly,true);assert.equal(note.changed.schedule,false);
    assert.equal(note.scheduledLimit,null);
    assert.equal(preview('update',{request:{timezone:'Asia/Kathmandu'}}).changed.schedule,true);
    const paused=preview('pause');assert.equal(paused.next.length,0);assert.equal(paused.stopsCurrentTurn,false);
    const once={...before,status:'paused',type:'once',run_at:now-1};
    delete once.expression;delete once.timezone;
    assert.equal(preview('resume',{before:once}).blocked,'future-run-at-required');
    assert.equal(preview('resume',{before:{...once,run_at:now+60}}).scheduledLimit,1);
    const attempt={object:'agent.automation.invocation',id:'inv_1',automation_id:id,source:{type:'automation',automation:before},
        status:'completed',created_at:now-3,scheduled_at:now-60};
    const params={invocation:attempt,expectedInvocationId:'inv_1',expectedScheduledAt:now-60};
    const stopped=preview('delete',params);
    assert.equal(stopped.attempt.delivery,'completed');assert.equal(stopped.attempt.sessionGoal,'unverified');
    assert.equal(preview('resume',{...params,expectedScheduledAt:now-5}).attempt.identity,'unverified');
    assert.throws(()=>preview('resume',{before:{...before,id:'different'}}));
    for(const expression of ['61 0 * * *','@yearly','* * * * */0','1-2-3 * * * *'])
        assert.throws(()=>preview('update',{request:{expression}}));
    for(const action of ['automations.create','automations.resume','automations.update']){
        for(const entry of [discover(action).matches[0],compactCatalog().find(r=>r.action===action)]){
            assert.equal(entry.futureWork.mayIncurCharges,true);
            assert.equal(entry.futureWork.maySchedule,true);
            assert.equal(entry.startsRemoteWork,false);
        }
    }
});
