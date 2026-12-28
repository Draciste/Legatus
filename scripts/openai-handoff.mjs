// Append a single decision before making any receipt visible. Projects have
// independent, immutable sequence numbers. A new process can finish a stopped
// writer. A compact completion marker keeps the slot reserved permanently.
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {lstatSync,unlinkSync} from 'node:fs';
import {lstat,readFile} from 'node:fs/promises';
import {parseApiJson} from './openai-json.mjs';
import {randomUUID} from 'node:crypto';
import {open,rename,unlink} from 'node:fs/promises';

// process.exit skips finally. Cover only this process's still-active writes
// and only while the temporary name identifies the exact opened file.
// Never scan a shared store for orphans or infer ownership from a PID.
const active=new Map();
function removeOwnStages(){
    for(const [tmp,original] of active){
        try{
            const now=lstatSync(tmp,{bigint:true});
            if(now.isFile()&&now.dev===original.dev&&now.ino===original.ino)unlinkSync(tmp);
        }catch{} // Exit cleanup is best effort. Never unlink the published name.
    }
}

export async function trackStage(tmp,handle){
    const stat=await handle.stat({bigint:true});
    if(stat.isFile()&&stat.ino){
        if(!active.size)process.once('exit',removeOwnStages);
        active.set(tmp,stat);
    }
    return ()=>{
        active.delete(tmp);
        if(!active.size)process.off('exit',removeOwnStages);
    };
}

// A damaged installation may have no updater. Keep the durable read path
// self-contained even when qualifying that partial installation.
async function compact(file,decision,hash){
    const marker={index:decision.index,done:true,digest:decision.digest};
    const tmp=path.join(path.dirname(file),randomUUID()+'.tmp');
    const unchanged=row=>row?.index===marker.index&&row.digest===marker.digest&&
        Object.keys(row).length===3&&Array.isArray(row.records)&&hash(row.records)===marker.digest;
    let handle,release;
    try{
        handle=await open(tmp,'wx',0o600);
        try{release=await trackStage(tmp,handle);await handle.writeFile(JSON.stringify(marker));await handle.sync();}finally{await handle.close();}
        // A concurrent Windows reader can briefly block replacement. Only
        // retry this local marker, and only while our original decision is
        // still present. Another writer can complete it during the backoff.
        const backoff=[6,12,24,48,96];
        for(let attempt=0;;attempt++){
            const current=await existing(file,6*1024*1024);
            if(isDeepStrictEqual(current,marker)) return;
            if(!unchanged(current)) throw conflict();
            try { await rename(tmp,file); return; }
            catch(error){
                if(attempt<backoff.length&&['EPERM','EBUSY'].includes(error.code)){
                    await delay(backoff[attempt]);
                    continue;
                }
                const last=await existing(file,6*1024*1024);
                if(isDeepStrictEqual(last,marker)) return;
                if(!unchanged(last)) throw conflict();
                throw error;
            }
        }
    }catch(error){
        if(error.code==='HANDOFF_CONFLICT')throw error;
        throw Object.assign(Error('Receipt publication is unconfirmed. Reconcile the original ID by read only. Do not resubmit.',{cause:error}),
            {code:'HANDOFF_PENDING',localCode:error.code});
    }finally{
        try{if(handle)await unlink(tmp).catch(()=>{});}finally{release?.();}
    }
}

export const conflict=()=>Object.assign(Error('Existing receipt conflicts with this handoff. Inspect the stored receipt before retrying.'),{code:'HANDOFF_CONFLICT'});
export async function existing(file,limit=4*1024*1024){
    const s=await lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(!s)return;
    if(!s.isFile()||s.size>limit)throw Error('Invalid receipt type or size.');
    return parseApiJson(new TextDecoder('utf-8',{fatal:true}).decode(await readFile(file)));
}

export async function commitRecords(dir,records,{hash,publishOnce,observe=()=>{}}){
    const ledger=path.join(dir,'.transactions');
    const slot=index=>hash(['commit',index]);
    const file=index=>path.join(ledger,slot(index)+'.json');
    const exists=async i=>Boolean(await lstat(file(i)).catch(e=>{if(e.code!=='ENOENT')throw e;}));
    const validEntries=list=>Array.isArray(list)&&list.length>0&&list.length<=4&&
        list.every(r=>typeof r?.key==='string'&&/^[a-f0-9]{64}$/.test(r.key)&&r.value&&typeof r.value==='object')&&
        new Set(list.map(r=>r.key)).size===list.length;
    if(!validEntries(records))throw Error('Invalid receipt group.');
    // A group that cannot be materialized must never reserve a slot.
    for(const {value} of records)if(Buffer.byteLength(JSON.stringify(value))>=4*1024*1024)
        throw Error('Use explicit export for large results.');
    // Find the latest contiguous decision without scanning earlier payloads.
    let lo=0,hi=1;
    while(await exists(hi)){
        lo=hi;hi*=2;
        if(!Number.isSafeInteger(hi))throw Error('Invalid transaction sequence.');
    }
    while(hi-lo>1){
        const mid=Math.floor((lo+hi)/2);
        if(await exists(mid))lo=mid;else hi=mid;
    }
    async function finish(index,decision){
        if(!decision||decision.index!==index)throw Error('Invalid recovery journal.');
        if(decision.done===true){
            if(!/^[a-f0-9]{64}$/.test(decision.digest)||Object.keys(decision).length!==3)
                throw Error('Invalid recovery marker.');
            return;
        }
        if(!validEntries(decision.records)||decision.digest!==hash(decision.records))
            throw Error('Invalid recovery transaction.');
        for(const {key,value} of decision.records){
            await publishOnce(dir,key,value);
            observe('receipt',key);
        }
        // Keep one name for every decision. Helpers can only materialize the
        // same immutable receipts and compact the same transaction.
        await compact(file(index),decision,hash);
    }
    for(let n=0;n<64;n++,lo++){
        if(lo)await finish(lo,await existing(file(lo),6*1024*1024));
        const missing=[];
        for(const entry of records){
            const prior=await existing(path.join(dir,entry.key+'.json'));
            if(prior===undefined)missing.push(entry);
            else if(hash(prior)!==hash(entry.value))throw conflict();
        }
        if(!missing.length)return new Set();
        const index=lo+1;
        const decision={index,records:missing,digest:hash(missing)};
        let won;
        try{won=await publishOnce(ledger,slot(index),decision,undefined,6*1024*1024);}
        catch(error){if(error.code==='HANDOFF_CONFLICT')continue;throw error;}
        if(!won.first)continue;
        observe('decided');
        await finish(index,decision);
        return new Set(missing.map(row=>row.key));
    }
    throw Error('Recovery busy. Repeat the read, never the original submission.');
}
