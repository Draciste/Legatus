// Read-only preview. Never create a schedule to test it.
import {sourceEvidence} from './public-contract.mjs';
import {previewZone} from './zone-clock.mjs';
import {isDeepStrictEqual} from 'node:util';
const dict=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const key=x=>typeof x==='string'&&/^[\w-]{1,256}$/.test(x);
const stamp=x=>Number.isSafeInteger(x)&&x>=0&&x<253402300800;
const fields=['expression','timezone','run_at'];
const mutations=['create','update','pause','resume','delete'];
const day=86400;
export function automationEffect(action){
    if(typeof action!=='string'||!action.startsWith('automations.')||!mutations.includes(action.slice(12)))return;
    const enables=['automations.create','automations.resume','automations.update'].includes(action);
    return {maySchedule:enables,mayRepeat:enables,mayIncurCharges:enables,mayHaveAcceptedWork:!action.endsWith('.create'),
        stopsCurrentTurn:false,manualWhilePaused:true,bounds:'check target and plan with automations.preview'};
}
function values(expr,min,max,names=[]){
    const out=new Set();
    function num(raw){
        const index=names.indexOf(raw.toUpperCase());
        const n=index>=0?index+min:/^\d+$/.test(raw)?Number(raw):NaN;
        if(!Number.isInteger(n)||n<min||n>max)throw Error('Unsupported or invalid cron value.');
        return n;
    }
    for(const text of expr.split(',')){
        const [range,step='1',...extra]=text.split('/');
        if(extra.length||!/^[1-9]\d*$/.test(step)||Number(step)>max+1)throw Error('Unsupported cron step.');
        const [lo,hi,...rest]=range==='*'?[min,max]:range.split('-').map(num);
        const end=hi??(text.includes('/')?max:lo);
        if(rest.length||lo>end)throw Error('Invalid cron range.');
        for(let n=lo;n<=end;n+=Number(step))out.add(n);
    }
    return out;
}
function clock(expression,timezone){
    if(typeof expression!=='string'||expression.length>256||typeof timezone!=='string'||
        !/^[A-Za-z][\w+./-]{0,127}$/.test(timezone))throw Error('Supply a cron expression and IANA zone.');
    const f=expression.trim().split(/\s+/);
    if(f.length!==5)throw Error('Use five cron fields.');
    const [minutes,hours,dom,month,dow]=[values(f[0],0,59),values(f[1],0,23),values(f[2],1,31),
        values(f[3],1,12,'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')),
        values(f[4],0,7,'SUN MON TUE WED THU FRI SAT'.split(' '))];
    const zone=previewZone(timezone),{wall}=zone;
    return function next(now,limit){
        const first=Math.floor(wall(now)/day)*day;
        const hits=[];
        let skipped=0,folds=0;
        for(let date=first;date<=first+8*366*day&&date<253402387200&&hits.length<limit;date+=day){
            const d=new Date(date*1000),dowOK=dow.has(d.getUTCDay())||d.getUTCDay()===0&&dow.has(7),domOK=dom.has(d.getUTCDate());
            if(!month.has(d.getUTCMonth()+1)||!(f[2].startsWith('*')||f[4].startsWith('*')?domOK&&dowOK:domOK||dowOK))continue;
            // Each UTC candidate must round-trip to the exact local wall time.
            const offsets=new Set([-day,0,day,2*day].map(t=>wall(date+t)-(date+t)));
            const candidates=[];
            for(const h of hours)for(const m of minutes){
                const civil=date+h*3600+m*60;
                const actual=[...offsets].map(o=>civil-o).filter(s=>wall(s)===civil);
                if(!actual.length&&civil>wall(now))skipped++;
                if(actual.length>1&&actual.some(s=>s>now))folds++;
                for(const instant of actual)if(instant>now&&stamp(instant))candidates.push({unix:instant,zoneEvidence:zone.inspect(instant),
                    utc:new Date(instant*1000).toISOString(),local:new Date(civil*1000).toISOString().slice(0,16),
                    ambiguous:actual.length>1});
            }
            candidates.sort((a,b)=>a.unix-b.unix);
            hits.push(...candidates.slice(0,limit-hits.length));
        }
        return {next:hits,zoneRules:zone.describe(now,hits),skippedWallTimes:skipped,repeatedWallTimes:folds,horizonYears:8,
            providerDstPolicy:'unverified',completePreview:hits.length===limit};
    };
}
function scope(target){
    if(target?.type==='existing_session'&&key(target.session_id))
        return {type:target.type,sessionId:target.session_id,access:'check inherited session tools and grants'};
    if(target?.type==='new_session'&&dict(target.environment))
        return {type:target.type,environment:key(target.environment.type)?target.environment.type:'unknown',
            vaultCount:Array.isArray(target.vault_ids)?target.vault_ids.length:null,agentId:key(target.agent_id)?target.agent_id:null,
            tools:Array.isArray(target.agent?.tools)?target.agent.tools.map(t=>key(t?.type)?t.type:'unknown'):null,
            access:'check effective environment, identity, tools and vault grants'};
    throw Error('A complete invocation target is needed.');
}
export async function cachedPreview(input,dir){
    const {withLifecycle}=await import('./openai-watch.mjs');
    const preview=previewAutomation(input);
    if(!preview.zoneRules)return preview;
    const recorded=(await withLifecycle({},dir))[sourceEvidence]?.timezone;
    return recorded?{...preview,zoneRules:{...preview.zoneRules,
        update:{state:recorded.state,freshness:recorded.freshness,checked:recorded.lastSuccess,
            available:recorded.observation?.revision??null,automaticReplacement:false}}}:preview;
}

export function previewAutomation({action,id,request={},before,now=Math.floor(Date.now()/1000),limit=3,invocation,expectedInvocationId,expectedScheduledAt}){
    if(!automationEffect(action??'')||!stamp(now)||!Number.isInteger(limit)||limit<1||limit>20||!dict(request))
        throw Error('Specify a supported automation change, timestamp and preview count 1–20.');
    const create=action.endsWith('.create'),update=action.endsWith('.update'),remove=action.endsWith('.delete');
    if(create?before!=null||id!=null:!dict(before)||!key(id)||before.id!==id||before.object!=='agent.automation'||
        !['once','periodic'].includes(before.type)||!['active','paused',...(before.type==='once'?['completed']:[])].includes(before.status))
        throw Error('Supply the matching current automation for a change.');
    const allowed=['name','target','metadata',...fields,...(create?['type']:[])];
    if(Object.keys(request).some(k=>!allowed.includes(k)||!create&&!update))throw Error('Unrecognized schedule change.');
    const after={...before,...request};
    const status=remove?'deleted':action.endsWith('.pause')?'paused':create||action.endsWith('.resume')?'active':before.status;
    const once=after.type==='once';
    if(!['once','periodic'].includes(after.type)||once&&(!stamp(after.run_at)||after.expression!=null||after.timezone!=null)||
        !once&&after.run_at!=null)throw Error('Schedule type or time is inconsistent.');
    const live=status==='active';
    const needsFuture=live&&once&&after.run_at<=now;
    const stopped=before?.status==='completed'&&['automations.pause','automations.resume'].includes(action);
    const next=live&&!stopped&&!needsFuture;
    const search=once?null:clock(after.expression,after.timezone);
    const plan=next?(once?{next:[{unix:after.run_at,utc:new Date(after.run_at*1000).toISOString()}]}:search(now,limit)):{next:[]};
    if(!next&&!once)plan.zoneRules=search(now,0).zoneRules;
    const changed=create||!isDeepStrictEqual(after.target,before.target);
    const scheduleChanged=create||fields.some(k=>!isDeepStrictEqual(after[k],before[k]));
    let attempt;
    if(invocation!==undefined){
        const same=!create&&invocation?.automation_id===id&&invocation.object==='agent.automation.invocation'&&
            key(expectedInvocationId)&&invocation.id===expectedInvocationId&&stamp(expectedScheduledAt)&&
            invocation.scheduled_at===expectedScheduledAt&&invocation.source?.type==='automation'&&
            invocation.source.automation?.id===id&&invocation.source.automation.object==='agent.automation'&&
            fields.every(k=>invocation.source.automation[k]===before[k])&&isDeepStrictEqual(before.target,invocation.source.automation.target)&&
            stamp(invocation.created_at)&&invocation.created_at<=now&&expectedScheduledAt<=now;
        attempt={identity:same?'matched':'unverified',delivery:same&&['queued','completed','failed','skipped'].includes(invocation.status)
            ?invocation.status:'unverified',sessionGoal:'unverified',deliveryCanOutlivePlan:true};
    }
    return {...automationEffect(action),action,simulation:true,now,status,blocked:needsFuture?'future-run-at-required':
        stopped?'completed-once':next&&!plan.next.length?'no-in-horizon':null,
        scheduling:once?'once':'periodic',timezone:once?'UTC':after.timezone,expression:after.expression,
        scheduledLimit:once?1:null,end:once?after.run_at:null,mayRepeat:live&&!once,
        changed:{target:changed,schedule:scheduleChanged,status:status!==before?.status,
            descriptionOnly:update&&!changed&&!scheduleChanged&&Object.keys(request).some(k=>!isDeepStrictEqual(before[k],after[k]))},
        target:scope(after.target),attempt,...plan,authorization:'not-assessed',result:'unverified'};
}
