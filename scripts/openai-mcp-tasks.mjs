// Optional, explicitly provisioned, one local trust domain per directory.
// The capability belongs to a request. Untrusted clientInfo is never an identity.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, opendir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { checkPublicationTarget, discardStagedArtifact, openStagedArtifact,
    pinPublicationTarget, publishFile } from './publish-openai-file.mjs';

export const taskExtension = 'io.modelcontextprotocol/tasks';
const ttlMs = 120000;
const taskPattern = /^(\d{13})-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const failed = {status:'failed',error:{code:-32603,message:'Checkpoint read interrupted. Start a new local read.'}};

// Windows can spell the same directory with an 8.3 segment or different
// casing. Normalize once at startup. Never loosen identity checks on a cursor.
export async function directoryRoot(directory) {
    if (!directory) return null;
    if (!path.isAbsolute(directory)) throw Error('Pass absolute paths for local directories.');
    const requested = path.resolve(directory);
    const canonical = await realpath(requested);
    const failure = () => Error('Use an unlinked local directory with a stable identity.');
    if (canonical !== requested) {
        if (process.platform !== 'win32') throw failure();
        // Reject junctions and symlinks, including a redirect in an ancestor.
        for (let part=requested; path.dirname(part)!==part; part=path.dirname(part)) {
            const info=await lstat(part);
            if (!info.isDirectory() || info.isSymbolicLink()) throw failure();
        }
    }
    const original=await lstat(requested,{bigint:true});
    const actual=await lstat(canonical,{bigint:true});
    if (!original.isDirectory() || !actual.isDirectory() || !actual.ino ||
        original.dev!==actual.dev || original.ino!==actual.ino || await realpath(requested)!==canonical)
        throw failure();
    return canonical;
}

export async function provisionTasks(directory, checkpoints, results) {
    if (!directory) return null;
    const root = await directoryRoot(directory);
    const contains=(parent,child)=>{
        const childPath=path.relative(parent,child);
        return !path.isAbsolute(childPath) && !/^\.\.(?:[\\/]|$)/.test(childPath);
    };
    const overlaps = (a,b) => contains(a,b) || contains(b,a);
    const invalid = () => Error('Configure checkpoints and use a separate absolute private task directory outside results.');
    if (!checkpoints || [checkpoints,results].some(dir => dir && overlaps(directory,dir))) throw invalid();
    checkpoints = await directoryRoot(checkpoints);
    results = await directoryRoot(results);
    if (overlaps(root,checkpoints) || (results && overlaps(root,results))) throw invalid();
    const source = await pinPublicationTarget(path.join(checkpoints,'scope'));
    const store = await pinPublicationTarget(path.join(root,'scope'));
    if (source.identity.dev===store.identity.dev && source.identity.ino===store.identity.ino)
        throw Error('MCP tasks cannot use the checkpoint directory.');
    if (process.getuid && (BigInt(process.getuid()) !== store.identity.uid || store.identity.mode & 0o077n))
        throw Error('MCP task directory must be private to the current user.');
    const scope = createHash('sha256').update([checkpoints,source.identity.dev,source.identity.ino,
        root,store.identity.dev,store.identity.ino].join('\0')).digest('hex');
    const operations = new Map();
    const prefix = 'legatus-'+scope+'-';
    const file = (id,kind) => path.join(root,prefix+id+'.'+kind);
    const check = () => Promise.all([checkPublicationTarget(store),checkPublicationTarget(source)]);
    async function read(id,kind,remove=false) {
        const name = file(id,kind);
        let info;
        try { info = await lstat(name,{bigint:true}); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        if (!info.isFile() || !info.ino || info.size>2097152n || process.getuid &&
            (info.uid!==store.identity.uid || info.mode & 0o077n)) throw Error('Invalid MCP task file.');
        const stream = await openStagedArtifact(name,constants.O_RDONLY|(constants.O_NOFOLLOW??0),store);
        let parsed;
        try {
            const current = await stream.stat({bigint:true});
            if (info.ino!==current.ino || info.dev!==current.dev || info.size!==current.size)
                throw Error('MCP task file changed.');
            parsed = JSON.parse(await stream.readFile('utf8'));
            if (parsed.scope!==scope || parsed.data?.taskId!==id || parsed.data.createdAt!==new Date(Number(id.slice(0,13))).toISOString())
                throw Error('MCP task identity changed.');
        } finally { await stream.close(); }
        if (remove) await discardStagedArtifact(name,info,store);
        return parsed;
    }
    async function publish(data,kind) {
        await check();
        const temporary=path.join(root,'.pending-'+randomUUID());
        const bytes=Buffer.from(JSON.stringify({scope,pid:process.pid,data}));
        const stream=await openStagedArtifact(temporary,'wx',store);
        let info;
        try {
            try {
                info=await stream.stat({bigint:true});
                await stream.writeFile(bytes);
                await stream.sync();
            } finally { await stream.close(); }
            // Only the first terminal writer wins, including between processes.
            const destination=file(data.taskId,kind);
            await publishFile(temporary,destination,{target:{...store,destination},expectedBytes:bytes.length,
                expectedSha256:createHash('sha256').update(bytes).digest('hex')});
        } catch (error) {
            if (error.code!=='EEXIST' || kind!=='done' || !await read(data.taskId,kind)) throw error;
        } finally { await discardStagedArtifact(temporary,info,store); }
    }
    let timer,expiry=Infinity;
    function schedule(at) {
        if(at>=expiry)return;
        if(timer)clearTimeout(timer);
        expiry=at;
        timer=setTimeout(()=>{
            expiry=Infinity;
            collect().catch(()=>process.stderr.write('Check the Legatus MCP task store for expired records.\n'));
        },Math.min(2147483647,Math.max(1,at-Date.now()))).unref();
    }
    let collection;
    async function collect() {
        return collection??=sweep().finally(()=>{collection=undefined;});
    }
    async function sweep() {
        await check();
        let count=0;
        for await(const entry of await opendir(root)){
            if(!entry.name.startsWith(prefix))continue;
            const kind=entry.name.endsWith('.start')?'start':entry.name.endsWith('.done')?'done':null;
            if(!kind)continue;
            const id=entry.name.slice(prefix.length,-(kind.length+1));
            if(!taskPattern.test(id)) continue;
            const expires=Number(id.slice(0,13))+ttlMs;
            if(Date.now()<expires) {
                if(kind==='start')count++;
                schedule(expires);
                continue;
            }
            operations.get(id)?.controller.abort();
            try { await read(id,kind,true); }
            catch(error){ if(error.code!=='ENOENT')throw error; }
        }
        return count;
    }
    async function finish(task,details){
        const end=Number(task.taskId.slice(0,13))+ttlMs;
        if(Date.now()>=end)return;
        await publish({...task,...details,lastUpdatedAt:new Date().toISOString()},'done');
        schedule(end);
    }
    async function access(id,cancel=false) {
        if(typeof id!=='string' || !taskPattern.test(id)) return null;
        await check();
        const age=Date.now()-Number(id.slice(0,13));
        if(age<0 || age>=ttlMs) { if(age>=ttlMs) await collect(); return null; }
        const start=await read(id,'start');
        if(!start) return null;
        let done=await read(id,'done');
        if(!done){
            let orphan=false;
            try { process.kill(start.pid,0); } catch(error) { orphan=error.code==='ESRCH'; }
            if(cancel || orphan){
                await finish(start.data,cancel?{status:'cancelled'}:failed);
                if(cancel) operations.get(id)?.controller.abort();
                done=await read(id,'done');
            }
        }
        return (done??start).data;
    }
    await collect();
    let launching=0;
    return {access,
        async start(run) {
            // Hold a slot across asynchronous directory reads and publication.
            if(operations.size+launching>=2)return null;
            ++launching;
            try {
                if((await collect())+launching>24)return null;
                return await begin(run);
            } finally {--launching;}
        },
        drain:()=>Promise.all([...operations.values()].map(item=>item.work))};
    async function begin(run) {
            const now=Date.now(), stamp=new Date(now).toISOString();
            const task={taskId:now+'-'+randomUUID(),status:'working',createdAt:stamp,lastUpdatedAt:stamp,ttlMs,pollIntervalMs:1500};
            await publish(task,'start');
            schedule(now+ttlMs);
            if(!await access(task.taskId)) throw Error('Could not recover new MCP task.');
            const controller=new AbortController();
            const work=Promise.resolve().then(()=>run(controller.signal)).then(result=>{
                if(!result) return finish(task,failed);
                return finish(task,{status:'completed',result});
            }).catch(()=>finish(task,failed)).catch(()=>{
                process.stderr.write('Legatus MCP task completion could not be persisted.\n');
            }).finally(()=>operations.delete(task.taskId));
            operations.set(task.taskId,{controller,work});
            return task;
    }
}
