import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {previewAutomation} from '../openai-schedule.mjs';
import {acceptsZone,decodeZones,previewZone,zoneDigest,zoneRevision} from '../zone-clock.mjs';

const unix=s=>Date.parse(s)/1000;
const plan=(timezone,expression,date,limit=1)=>previewAutomation({action:'automations.create',
    now:unix(date),limit,request:{name:'example',type:'periodic',expression,timezone,
    target:{type:'existing_session',session_id:'s1',instructions:'Stop here.'}}});

test('pinned IANA rules cover the Cuban exception, its end, aliases, Prague and UTC',()=>{
    for(const [date,expected] of [
        ['2026-10-25','18'],['2026-12-29','18'],['2027-01-18','18'],['2027-07-01','18'],
        ['2027-11-06','18'],['2027-11-07','19']]){
        for(const [zone,hour] of [['Cuba',expected],['America/Havana',expected],
            ['Europe/Prague',date==='2027-07-01'?'12':'13'],['UTC','14']]){
            const sim=plan(zone,'0 14 * * *',date+'T00:01:00Z');
            assert.equal(sim.simulation,true);
            assert.equal(sim.timezone,zone);
            assert.equal(sim.zoneRules.provider,'unverified');
            assert.equal(sim.zoneRules.packaged,zoneRevision);
            assert.equal(sim.zoneRules.tableSha256,zoneDigest);
            assert.equal(sim.zoneRules.host,process.versions.tz??null);
            const next=sim.next[0];
            assert.equal(next.utc,date+'T'+hour+':00:00.000Z');
            assert.equal(next.local,date+'T14:00');
            assert.equal(next.zoneEvidence.offsetSeconds,3600*(14-Number(hour)));
            assert.equal(next.zoneEvidence.unix,next.unix);
        }
    }
});

test('offset evidence is instant-specific. A stale version alone does not establish a conflict',()=>{
    const now=unix('2026-12-29T04:30:00Z');
    const old=previewZone('America/Havana','2026e',()=>-5*3600);
    assert.deepEqual(old.inspect(now),{unix:now,source:'legatus-iana',revision:zoneRevision,offsetSeconds:-4*3600,
        packagedOffsetSeconds:-4*3600,hostOffsetSeconds:-5*3600,comparison:'differ'});
    assert.equal(old.describe(now).disagreement,true);
    assert.equal(new Date(old.wall(now)*1000).toISOString(),'2026-12-29T00:30:00.000Z');
    assert.equal(previewZone('Europe/Prague','2026e',()=>3600).describe(now).disagreement,false);
    const fresh=previewZone('Europe/Prague','2099a',()=>7200);
    assert.equal(fresh.inspect(now).source,'node-icu');
    assert.equal(fresh.inspect(now).comparison,'differ');
    assert.equal(fresh.wall(now),now+7200);
    const without=previewZone('America/Havana',null,null);
    assert.equal(without.inspect(now).comparison,'unverified');
    assert.equal(without.wall(now),now-4*3600);
    assert.throws(()=>without.wall(unix('2111-01-01T00:00:00Z')),/outside/);
});

test('half-hour folds, skipped dates, quarter hours and midnight use UTC round trips',()=>{
    const half=plan('Australia/Lord_Howe','45 1 * * *','2026-04-04T10:00:00Z',2);
    assert.equal(half.next[1].unix-half.next[0].unix,1800);
    assert.equal(half.next[0].local,half.next[1].local);
    assert.equal(half.repeatedWallTimes,1);
    const dl=plan('Pacific/Apia','0 12 * * *','2011-12-29T23:59:00Z');
    assert.equal(dl.skippedWallTimes,1);
    assert.equal(dl.next[0].local,'2011-12-31T12:00');
    assert.equal(plan('Asia/Kathmandu','0 0 * * *','2026-12-28T15:00:00Z').next[0].utc,'2026-12-28T18:15:00.000Z');
    assert.equal(plan('UTC','0 0 29 FEB *','2096-03-01T00:00:00Z').next[0].utc,'2104-02-29T00:00:00.000Z');
});

test('damaged or unknown data are not interpreted as a zero offset',()=>{
    const bytes=readFileSync(new URL('../zone-data.json',import.meta.url));
    assert.equal(decodeZones(bytes).zones.size,598);
    const data=JSON.parse(bytes.toString('utf8'));
    data.tables[data.zones['America/Havana']][1]=0;
    for(const bad of [Buffer.from(JSON.stringify(data)+'\n'),Buffer.alloc(0),bytes.subarray(0,-1)])
        assert.throws(()=>decodeZones(bad),/differ/);
    for(const bad of ['Etc/Nonexistent','Factory','..','Not/AZone','/UTC','☘','UTC\n','__proto__',null,7]){
        assert.equal(acceptsZone(bad),false);
        assert.throws(()=>plan(bad,'0 0 * * *','2026-12-28T00:00:00Z'));
    }
});
