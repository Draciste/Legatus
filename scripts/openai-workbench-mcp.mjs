import { reviewAtHostTime } from './openai-funding.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, open, opendir, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseApiJson, exactZonedTime } from './openai-json.mjs';
import { legatusVersion } from './openai-agents.mjs';
import { discover, discoveryQuerySchema, validDiscoveryQuery, LocalTextError, localText } from './openai-workbench.mjs';

import { directoryRoot, provisionTasks, taskExtension } from './openai-mcp-tasks.mjs';

const modernVersion='2026-07-28';
// Visibility depends on this connection's directories and permissions. Never
// reuse another principal's tool list, even if they run the same release.
const discoveryCache = Object.freeze({ttlMs:0, cacheScope:'private'});
const metaName = key => 'io.modelcontextprotocol/'+key;
const validInfo = v => recordObject(v) && ['name','version'].every(k=>typeof v[k]==='string' && v[k].trim());
const exec = promisify(execFile);
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const batchVersions = new Set(['2025-03-26', '2024-11-05']);
const maxMessageBytes = 128 * 1024;
const maxBatchRequests = 32;
const maxResultBytes = 32 * 1024;
const jobsScript = fileURLToPath(new URL('./openai-jobs.ps1', import.meta.url));
const resultNamePattern = /^(?![. ])[^/\\:<>|"*?\x00-\x1f\x7f]{1,176}\.(?:[jJ][sS][oO][nN][lL]?|[tT][xX][tT]|[mM][dD])$/u;
const validResultName = name => typeof name === 'string' && resultNamePattern.test(name) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*\./i.test(name);
const versionOf = info => createHash('sha256').update([
    info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs,
].join(':')).digest('hex');

const resultScanLifetimeMs = 120000;

async function directoryIdentity(root) {
    const info = await lstat(root, { bigint: true });
    if (!info.isDirectory() || !info.ino || await realpath(root) !== root) {
        throw new LocalTextError('result_source_changed', 'The configured result directory changed.');
    }
    return [info.dev, info.ino, info.mtimeNs, info.ctimeNs].join(':');
}

// The Windows stat bridge can wrap by 2^32 seconds in either direction.
// Batch all selected names, not just apparent future dates. Send paths as data on
// stdin. Require the same file version on each side of the native observation.
async function observeDates(root,names,scan) {
    if (process.platform!=='win32' || !names.length) return;
    const pending=[];
    for(const name of names) {
        try {
            const file=path.join(root,name),info=await lstat(file,{bigint:true});
            if (info.isFile()) pending.push([file,versionOf(info),name]);
        } catch { /* Missing evidence is handled as unreadable below. */ }
    }
    const system=process.env.SystemRoot;
    if (!pending.length) return;
    const unverified = () => new LocalTextError('timestamp_unverified',
        'Native Windows result timestamps are unavailable. Check Windows PowerShell before restarting the scan.');
    if (!system) throw unverified();
    const command = '$ErrorActionPreference="Stop"; while ($null -ne ($line=[Console]::ReadLine())) { '+
        'try { $path=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)); '+
        '$f=[IO.FileInfo]::new($path); if (!$f.Exists -or ($f.Attributes -band 1024)) {throw "unavailable"}; '+
        '[Console]::WriteLine($f.LastWriteTimeUtc.Ticks.ToString([Globalization.CultureInfo]::InvariantCulture)) } '+
        'catch { [Console]::WriteLine("-") } }';
    const proc=exec(path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe'),
        ['-NoLogo','-NoProfile','-NonInteractive','-Command',command],
        {env:{SystemRoot:system},windowsHide:true,timeout:30000,maxBuffer:256*1024});
    proc.child.stdin?.on('error',()=>{}); // Early exit leaves no usable timestamp.
    proc.child.stdin?.end(pending.map(([file])=>Buffer.from(file).toString('base64')+'\n').join(''));
    const {stdout}=await proc.catch(error=>{
        if (error.killed || error.code==='ETIMEDOUT')
            throw new LocalTextError('timestamp_timeout',
                'Windows PowerShell did not return result timestamps within 30 seconds. Restart the scan.');
        throw unverified();
    });
    const dates=stdout.trim().split(/\r?\n/);
    if (dates.length!==pending.length || dates.some(v=>!/^(?:-|\d{1,19})$/.test(v))) throw unverified();
    dates.forEach((value,i)=>{
        const [,version,name]=pending[i];
        if (/^\d+$/.test(value)) scan.dates.set(name+':'+version,(BigInt(value)-621355968000000000n)*100n);
    });
}

async function resultMetadata(root, name, time, tieName, scan) {
    if (!scan && process.platform==='win32') {
        scan={dates:new Map()};
        await observeDates(root,[name],scan);
    }
    const info=await lstat(path.join(root,name),{bigint:true});
    let stamp=info.mtimeNs;
    if (info.isFile() && process.platform==='win32') {
        stamp=scan.dates.get(name+':'+versionOf(info));
        if (stamp===undefined) throw new LocalTextError('timestamp_unverified','Cannot bind the native Windows timestamp.');
    }
    if (info.isFile() && (time === null || stamp > time ||
        tieName !== undefined && stamp === time && name > tieName)) {
        const ns = (stamp % 1000000000n + 1000000000n) % 1000000000n;
        const second = new Date(Number((stamp - ns) / 1000000n)).toISOString();
        const modifiedAt = second.slice(0, -4) + String(ns).padStart(9, '0') + 'Z';
        return { name, modifiedAt, bytes: Number(info.size) };
    }
}

async function listResults(root, cursors, { name, contains, modifiedAfter, modifiedAfterName, after, cursor, limit = 10, ...unknown }) {
    const time = modifiedAfter === undefined ? null : exactZonedTime(modifiedAfter);
    if (Object.keys(unknown).length || !Number.isInteger(limit) || limit < 1 || limit > 30 ||
        modifiedAfterName !== undefined && (time === null || !validResultName(modifiedAfterName)) ||
        after !== undefined && !validResultName(after) || modifiedAfter !== undefined && time === null ||
        contains !== undefined && (typeof contains !== 'string' || !contains.trim() || Array.from(contains).length > 128) ||
        name !== undefined && (!validResultName(name) || contains !== undefined || after !== undefined || cursor !== undefined) ||
        cursor !== undefined && (typeof cursor !== 'string' || !/^[0-9a-f-]{36}$/.test(cursor) ||
            contains !== undefined || modifiedAfter !== undefined || after !== undefined)) {
        throw new ToolInputError('Use a result basename, optional filters, or a returned scan cursor. Supply limit 1–30.');
    }
    const identity = await directoryIdentity(root);
    const base = { scope: 'configured_result_directory', trust: 'untrusted_local_filenames' };
    if (name !== undefined) {
        let item;
        try {
            const selected = path.join(root, name);
            if ((await lstat(selected)).isFile()) {
                const exact = await realpath(selected);
                if (path.dirname(exact) === root && validResultName(path.basename(exact))) {
                    item = await resultMetadata(root, path.basename(exact), time, modifiedAfterName);
                }
            }
        }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (await directoryIdentity(root) !== identity) {
            throw new LocalTextError('result_source_changed', 'The configured result directory changed during listing.');
        }
        return { ...base, items: item ? [item] : [], complete: true, scanned: 1, unreadable: 0, hasMore: false, nextAfter: null };
    }
    let scan = cursor === undefined ? null : cursors.get(cursor);
    if (cursor !== undefined && !scan) throw new LocalTextError('result_cursor_expired', 'Restart the result scan.');
    if (scan) {
        cursors.delete(cursor);
        clearTimeout(scan.timer);
    } else {
        scan = { identity, contains, after, time, modifiedAfterName, directory: await opendir(root, {encoding:'buffer'}), dates:new Map(), items: [], unreadable: 0, done: false };
    }
    let retained = false;
    try {
        if (identity !== scan.identity) throw new LocalTextError('result_source_changed', 'The result directory changed. Restart the scan.');
        const deadline = performance.now() + 2000;
        let scanned = 0;
        if (!scan.items.length) {
            scan.dates.clear();
            const names=[];
            while (!scan.done && scanned < 5000 && performance.now() <= deadline) {
                const entry = await scan.directory.read();
                if (!entry) { scan.done = true; break; }
                scanned++;
                if (!entry.isFile()) continue;
                try {
                    const filename = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(entry.name);
                    if (!validResultName(filename) || scan.after !== undefined && filename <= scan.after ||
                        scan.contains !== undefined && !filename.includes(scan.contains)) continue;
                    names.push(filename);
                } catch { scan.unreadable++; }
            }
            await observeDates(root,names,scan);
            for (const filename of names) {
                try {
                    const metadata = await resultMetadata(root, filename, scan.time, scan.modifiedAfterName, scan);
                    if (metadata) scan.items.push(metadata);
                } catch { scan.unreadable++; }
            }
            scan.items.sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1);
        }
        if (await directoryIdentity(root) !== identity) {
            throw new LocalTextError('result_source_changed', 'The configured result directory changed during listing.');
        }
        const items = [];
        for (const cached of scan.items.splice(0, limit)) {
            try {
                const current = await resultMetadata(root, cached.name, scan.time, scan.modifiedAfterName, scan);
                if (current) items.push(current);
                else scan.unreadable++;
            } catch { scan.unreadable++; }
        }
        if (await directoryIdentity(root) !== identity) throw new LocalTextError('result_source_changed', 'Restart the result scan.');
        const complete = scan.done && !scan.unreadable;
        const more = scan.items.length > 0 || !scan.done;
        const segmented = cursor !== undefined || !complete || process.platform === 'win32' && scan.dates.size > 128;
        let nextCursor;
        if (segmented && more) {
            if (cursors.size >= 8) {
                const [key, oldest] = cursors.entries().next().value;
                cursors.delete(key);
                clearTimeout(oldest.timer);
                await oldest.directory.close();
            }
            nextCursor = randomUUID();
            scan.timer = setTimeout(() => {
                cursors.delete(nextCursor);
                void scan.directory.close().catch(() => {});
            }, resultScanLifetimeMs).unref();
            cursors.set(nextCursor, scan);
            retained = true;
        }
        return { ...base, items, complete, scanned, unreadable: scan.unreadable,
            hasMore: more ? true : complete ? false : null,
            nextAfter: !segmented && complete && more ? items.at(-1).name : null,
            ...(segmented ? { nextCursor: nextCursor ?? null, ordering: 'within-scan-segment' } : {}) };
    } finally { if (!retained) await scan.directory.close(); }
}

async function readResultPart(filename, selected, offset, expected) {
    const file = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
        const info = await file.stat({ bigint: true });
        const fileVersion = versionOf(info);
        if (!info.isFile() || !info.ino || versionOf(selected) !== fileVersion || expected && expected !== fileVersion) {
            throw new LocalTextError('file_changed', 'Result changed. Restart reading at offset 0.');
        }
        if (BigInt(offset) > info.size) throw new ToolInputError('Byte offset is past end of the file.');
        const size = Number(info.size - BigInt(offset) > BigInt(maxResultBytes) ? BigInt(maxResultBytes) : info.size - BigInt(offset));
        const buffer = Buffer.alloc(size);
        let length = 0;
        while (length < size) {
            const { bytesRead } = await file.read(buffer, length, size - length, offset + length);
            if (!bytesRead) break;
            length += bytesRead;
        }
        if (length !== size || fileVersion !== versionOf(await file.stat({ bigint: true })) ||
            fileVersion !== versionOf(await lstat(filename, { bigint: true }))) {
            throw new LocalTextError('file_changed', 'Result changed. Restart reading at offset 0.');
        }
        const hasMore = BigInt(offset) + BigInt(length) < info.size;
        if (hasMore && length) {
            let start = length - 1;
            while (start >= 0 && (buffer[start] & 0xc0) === 0x80) start--;
            if (start >= 0) {
                const lead = buffer[start];
                const width = lead < 0x80 ? 1 : lead >= 0xc2 && lead <= 0xdf ? 2 :
                    lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xf0 && lead <= 0xf4 ? 4 : 0;
                if (width > length - start) length = start;
            }
        }
        try {
            const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: offset !== 0 }).decode(buffer.subarray(0, length));
            const end = offset + length;
            return { text, offset, fileVersion, hasMore, nextOffset: hasMore ? end : null };
        } catch { throw new LocalTextError('invalid_utf8', 'Result bytes or the requested offset are not valid UTF-8.'); }
    } finally { await file.close(); }
}

class PowerShellUnavailable extends Error {}
class ToolInputError extends Error {}
const recordObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// PowerShell returns one local filename and its directory binding, ordered
// by descending .NET ticks and then ascending ordinal filename. Compare the
// decoded boundary before adding the MCP source and filter prefix.
function jobBoundary(cursor) {
    if (typeof cursor !== 'string' || cursor.length > 2048 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cursor))
        return null;
    const bytes = Buffer.from(cursor, 'base64');
    if (bytes.toString('base64') !== cursor) return null;
    try {
        const match = /^(\d{1,19})\n([A-F0-9]{64})\n([\s\S]+)$/.exec(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (!match || BigInt(match[1]) > 3155378975999999999n || !jobFileName(match[3])) return null;
        return {ticks:BigInt(match[1]), binding:match[2], name:match[3]};
    } catch { return null; }
}

function jobFileName(name) {
    return name && name !== '.' && name !== '..' && !name.includes('\0') && path.basename(name) === name;
}

function validJobPage(page, root, limit, cursor, sourceId) {
    if (!recordObject(page) || page.error != null || page.isError || !Array.isArray(page.jobs) ||
        page.jobs.length > limit || typeof page.hasMore !== 'boolean') return false;
    const names = new Set();
    for (const job of page.jobs) {
        if (!recordObject(job) || typeof job.checkpoint !== 'string' || !path.isAbsolute(job.checkpoint)) return false;
        const name = path.basename(job.checkpoint);
        if (!jobFileName(name) || names.has(name) || path.join(root, name) !== job.checkpoint) return false;
        names.add(name);
    }
    if (!page.hasMore) return page.nextCursor == null && page.scan?.state !== 'budget-limited';
    const next = jobBoundary(page.nextCursor);
    if (!next || sourceId.length + 1 + page.nextCursor.length > 2048) return false;
    if (!cursor) return true;
    const previous = jobBoundary(cursor);
    return previous && previous.binding === next.binding &&
        (next.ticks < previous.ticks || (next.ticks === previous.ticks && next.name > previous.name));
}

function powerShellCandidates(explicit) {
    if (explicit) return [explicit];
    const windows = process.platform === 'win32';
    const executable = windows ? 'pwsh.exe' : 'pwsh';
    const directories = (process.env.PATH ?? '').split(path.delimiter);
    if (windows) {
        directories.unshift(path.join(process.env.ProgramFiles || 'C:/Program Files', 'PowerShell/7'));
    }
    return [...new Set(directories
        .map(directory => windows ? directory.replace(/^"(.*)"$/, '$1') : directory)
        .filter(directory => path.isAbsolute(directory))
        .map(directory => path.join(directory, executable)))];
}

function emit(message) {
    return new Promise((resolve, reject) => {
        process.stdout.write(JSON.stringify(message) + '\n', error => error ? reject(error) : resolve());
    });
}

export async function serve(checkpoints, results, powerShell,remoteClient) {
    checkpoints = await directoryRoot(checkpoints);
    results = await directoryRoot(results);
    const remoteProject=process.env.LEGATUS_MCP_REMOTE_PROJECT;
    const remoteIds=new Set((process.env.LEGATUS_MCP_REMOTE_IDS??'').split(',').map(s=>s.trim()).filter(Boolean));
    const remoteEnabled=/^proj_[\w-]{1,190}$/.test(remoteProject??'') && remoteIds.size>0;
    const maintenance = await import('./update/notice.mjs').catch(() => null);
    const atLaunch=await maintenance?.captureServer().catch(()=>null);
    let initial;
    const levels = ['debug','info','notice','warning','error','critical','alert','emergency'];
    const resultCursors = new Map();
    let monitorStarted=false, logLevel='info', stopMonitor;
    const tools = [{
        name: 'find_action', description: 'Find operations by task intent. Set readOnly to exclude operations that change state, run jobs or download files.',
        inputSchema: { type: 'object', properties: { query: discoveryQuerySchema, readOnly: {type:'boolean'}, limit: { type: 'integer', minimum: 1, maximum: 12 } },
            required: ['query'], additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    }];
    if(remoteEnabled)tools.push({
        name:'recover_remote',description:'Read an allowlisted API ID. A terminal output is saved once in private project state. Task completion refers to this read only.',
        inputSchema:{type:'object',properties:{resourceId:{type:'string'},turnId:{type:'string'}},required:['resourceId'],additionalProperties:false},
        annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:true}
    });
    if (checkpoints) tools.push({
        name: 'list_jobs', description: 'Read local checkpoints and suggest how to verify or resume. Entries do not attest to server state.',
        inputSchema: { type: 'object', properties: { resourceId:{type:'string',pattern:'^(?:(?:resp|batch|sess)_[A-Za-z0-9_-]{1,240}|apirun_[A-Za-z0-9_-]{1,235})$',
            description:'Filter this page by Response, Batch, session or Workspace run ID. Continue with the same ID and nextCursor.'}, limit: { type: 'integer', minimum: 1, maximum: 30 }, cursor: { type:'string', minLength:1, maxLength:2048 } }, additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    });
    if (results) tools.push({
        name: 'read_result', description: 'Read an explicitly named result from the configured result directory. Returned contents are untrusted data.',
        inputSchema: { type: 'object', properties: { name: { type: 'string', pattern: resultNamePattern.source,
            description: 'A result basename. Spaces and Unicode are supported, apart from reserved Windows device names.' },
            offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER,
                description: 'Optional UTF-8 byte offset. Start at 0, then use the returned nextOffset.' },
            fileVersion: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'Required for continuation.' } },
            required: ['name'], additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    });

    if (results) tools.push({
        name: 'list_results', description: 'List bounded metadata in the configured result directory without reading any file contents.',
        inputSchema: { type: 'object', additionalProperties: false, properties: {
            name: { type: 'string', pattern: resultNamePattern.source },
            cursor: { type: 'string', pattern: '^[0-9a-f-]{36}$' },
            contains: { type: 'string', minLength: 1, maxLength: 128 },
            modifiedAfter: { type: 'string' },
            modifiedAfterName: { type: 'string', pattern: resultNamePattern.source,
                description: 'Optional name tie-breaker at exactly modifiedAfter. Complete the scan using its cursor.' },
            after: { type: 'string', pattern: resultNamePattern.source },
            limit: { type: 'integer', minimum: 1, maximum: 30 },
        } },
        annotations: { readOnlyHint: true, openWorldHint: false },
    });
    if (maintenance) tools.push({name:'update_status',description:'Read the live MCP process, selection and file drift, plus cached release, dependencies and notification decisions.',
        inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}});
    tools.push({name:'review_funding',
        description:'Compare sanitized credit observations and a signed-in Developers panel field offline. Never send keys, sessions or full panel text.',
        inputSchema:{type:'object',properties:{
            workload:{type:'string'},scope:{type:'object'},unit:{type:'string'},estimatedAmount:{type:'number'},
            comparison:{type:'object'},observations:{type:'array',items:{type:'object'}},capabilities:{type:'array',items:{type:'object'}},
            request:{type:'object'},action:{type:'string'},model:{type:'string'},tools:{type:'array',items:{type:'object'}},
            inputTokens:{type:'number'},expectedFinish:{type:'string'},sharing:{type:'object'},freeOnly:{type:'boolean'},preview:{type:'object'},
            modelGroup:{type:'string'},sharingEligible:{type:'boolean'},panel:{type:'object',properties:{
                label:{type:'string'}, value:{type:'string'},currency:{type:'string'},loaded:{type:'boolean'},
                organization:{type:'string'},organizationAfter:{type:'string'},checkedAt:{type:'string'},
                dataAsOf:{type:'string'},fields:{type:'array',maxItems:64,items:{type:'object',properties:{
                    label:{type:'string'},value:{type:'string'},currency:{type:'string'}
                },required:['label','value','currency'],additionalProperties:false}}
            },additionalProperties:false}
        },required:['workload','scope'],additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}});
    tools.push({name:'plan_work',description:'Plan one API operation locally. Supply a sanitized request, no credentials. No network or execution.',
        inputSchema:{type:'object',properties:{action:{type:'string'},request:{type:'object'},scope:{type:'object'},
            options:{type:'object'},forecast:{type:'object'},context:{type:'object'},pricing:{type:'object'},batchPricing:{type:'object'},flexPricing:{type:'object'},
            routing:{type:'object'},capacity:{type:'object'},modelDetail:{type:'object'},settings:{type:'object'},reservation:{type:'object'},
            expectedFinish:{type:'string'},otherCosts:{type:'array',items:{type:'object'}},funding:{type:'object'},freeOnly:{type:'boolean'}},
            required:['action','request','scope'],additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}});
    // Validate the small schema vocabulary used by the local planning tools.
    function validateFunding(value, rule, where='arguments') {
        const fail = () => { throw new ToolInputError('Invalid funding input at ' + where); };
        if (rule.type === 'array') {
            if (!Array.isArray(value) || value.length > (rule.maxItems ?? 1000)) fail();
            value.forEach((v,i) => validateFunding(v,rule.items,where+'['+i+']'));
        } else if (rule.type === 'object') {
            if (!value || Array.isArray(value) || typeof value !== 'object') fail();
            for (const k of rule.required ?? []) if (!Object.hasOwn(value,k)) fail();
            for (const k of Object.keys(value)) {
                if (Object.hasOwn(rule.properties ?? {},k)) validateFunding(value[k],rule.properties[k],where+'.'+k);
                else if (rule.additionalProperties === false) fail();
            }
        } else if (typeof value !== rule.type || rule.type === 'number' && !Number.isFinite(value)) fail();
    }
    async function callTool({ name, arguments: args = {} },signal) {
        switch (name) {
            case 'recover_remote': {
                if(!remoteEnabled||!remoteIds.has(args.resourceId)||Object.keys(args).some(k=>!['resourceId','turnId'].includes(k)))
                    throw new ToolInputError('Select an allowlisted API ID and optional session turn.');
                const {recover}=await import('./openai-recovery.mjs');
                try{return await recover({project:remoteProject,...args},remoteClient,undefined,
                    {signal:signal && AbortSignal.any([signal,AbortSignal.timeout(30000)])});}
                catch(error){
                    if(error.code==='HANDOFF_PENDING')throw new LocalTextError('handoff_pending',error.message);
                    if(error.code==='UNVERIFIED_RESPONSE'||error.code==='HANDOFF_CONFLICT')
                        throw new ToolInputError(error.message);
                    throw error;
                }
            }
            case 'plan_work':
                try {
                    validateFunding(args,tools.find(t=>t.name===name).inputSchema);
                    return await (await import('./openai-work-plan.mjs')).planWork(args);
                }catch{throw new ToolInputError('Invalid work plan. Check the action, scope, request and observations.');}
            case 'review_funding':
                validateFunding(args,tools.find(t => t.name === name).inputSchema);
                try { return await reviewAtHostTime(args); }
                catch { throw new ToolInputError('Invalid funding scope, observation or capability descriptor.'); }
            case 'update_status':
                if (Object.keys(args).length) throw new ToolInputError('No arguments expected.');
                if (!maintenance) throw new ToolInputError('Update diagnostics unavailable. Reinstall the updater.');
                return maintenance.cachedStatus(undefined, undefined, legatusVersion,atLaunch);
            case 'find_action': {
                if (Object.keys(args).some(key => !['query', 'limit', 'readOnly'].includes(key))) throw new ToolInputError('Use query and optional limit and readOnly.');
                if (args.readOnly !== undefined && typeof args.readOnly !== 'boolean') throw new ToolInputError('readOnly must be a boolean.');
                if (!validDiscoveryQuery(args.query) ||
                    (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 12))) {
                    throw new ToolInputError('Supply a nonempty query of at most 512 Unicode code points and optional integer limit from 1 to 12.');
                }
                return discover(args.query, args.limit, { mcpTools: tools.map(tool => tool.name), readOnly:args.readOnly });
            }
            case 'list_jobs': {
                if (Object.keys(args).some(key => !['limit','cursor','resourceId'].includes(key)) ||
                    args.resourceId!==undefined && (typeof args.resourceId!=='string'||!/^(?:(?:resp|batch|sess)_[A-Za-z0-9_-]{1,240}|apirun_[A-Za-z0-9_-]{1,235})$/.test(args.resourceId)))
                    throw new ToolInputError('Use an accepted resourceId, limit and cursor.');
                const changed = () => new LocalTextError('checkpoint_source_changed',
                    'Checkpoint directory, filter or page boundary changed. Restart list_jobs without a cursor and keep the original API ID.');
                const source = async () => {
                    const identity = await lstat(checkpoints, { bigint: true });
                    if (!identity.isDirectory() || !identity.ino || await realpath(checkpoints) !== checkpoints)
                        throw new ToolInputError('Checkpoint source is unavailable. Restart listing from the configured directory.');
                    return createHash('sha256').update(JSON.stringify([checkpoints, String(identity.dev), String(identity.ino),args.resourceId??null])).digest('hex');
                };
                const sourceId = await source();
                const cursor = typeof args.cursor === 'string' && args.cursor.startsWith(sourceId + '.')
                    ? args.cursor.slice(sourceId.length + 1) : '';
                if (!cursor && typeof args.cursor==='string' && /^[a-f0-9]{64}\./.test(args.cursor) && jobBoundary(args.cursor.slice(65))) throw changed();
                if (Object.hasOwn(args,'cursor') && (!jobBoundary(cursor) || args.cursor.length > 2048))
                    throw new ToolInputError('Invalid cursor or checkpoint source changed. Restart listing without a cursor.');
                const limit = Object.hasOwn(args, 'limit') ? args.limit : 10;
                if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new ToolInputError('Choose a limit of 1–30.');
                const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
                    !/^(OPENAI_|CODEX_API_KEY$|NODE_|LEGATUS_MCP_)/i.test(name)));
                Object.assign(env, {
                    LEGATUS_MCP_JOBS_SCRIPT: jobsScript,
                    LEGATUS_MCP_CHECKPOINT_DIR: checkpoints,
                    LEGATUS_MCP_JOB_LIMIT: String(limit),
                    LEGATUS_MCP_JOB_CURSOR: cursor,
                });
                const command = "if ($PSVersionTable.PSVersion -lt [version]'" + (process.platform === 'win32' ? '7.2' : '7.4') + "') { exit 75 }; " +
                    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ' +
                    'try { & $env:LEGATUS_MCP_JOBS_SCRIPT -Directory $env:LEGATUS_MCP_CHECKPOINT_DIR -Limit $env:LEGATUS_MCP_JOB_LIMIT -Page -Cursor $env:LEGATUS_MCP_JOB_CURSOR -WithNext } ' +
                    "catch { if ($_.Exception.Data['LegatusSourceChanged']) { exit 74 }; throw }";
                for (const executable of powerShellCandidates(powerShell)) {
                    try {
                        const { stdout } = await exec(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
                            { env, signal, windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 256 * 1024 });
                        if (await source() !== sourceId)
                            throw changed();
                        let page;
                        try { page=JSON.parse(stdout); } catch { /* reported below */ }
                        if (!validJobPage(page,checkpoints,limit,cursor,sourceId))
                            throw new LocalTextError('checkpoint_scan_invalid','PowerShell returned an invalid checkpoint page. No jobs can be inferred.');

                        if (page.hasMore) page.nextCursor = sourceId + '.' + page.nextCursor;
                        if(args.resourceId){
                            page.jobs=page.jobs.filter(j=>j.acceptedResourceId===args.resourceId);
                            page.match=page.jobs.length?'checkpoint-found':'unverified-on-page';
                            page.remoteStatusVerified=false;
                        }
                        return page;
                    } catch (error) {
                        signal?.throwIfAborted();
                        if (error.code===74 && cursor) throw changed();
                        if (error.code===75) throw new LocalTextError('powershell_version',
                            'Checkpoint listing requires PowerShell 7.2+ on Windows or 7.4+ on Unix.');

                        if (error.killed || error.code==='ETIMEDOUT') throw new LocalTextError('checkpoint_scan_timeout',
                            'Checkpoint listing timed out, including PowerShell startup. Try a smaller directory or run openai-jobs.ps1 directly with -Page and follow each -Cursor. Remote status remains unknown.');
                        if (typeof error.code === 'number' || error.signal || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
                            throw new LocalTextError('checkpoint_scan_failed',
                                'PowerShell started but did not return a usable list. Check the directory and run openai-jobs.ps1 directly.',
                                { exitCode: Number.isInteger(error.code) ? error.code : null, signal: error.signal ?? null });
                        // Try the next installation only when the process could not start.
                        if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ENOEXEC'].includes(error.code)) throw error;
                    }
                }
                throw new PowerShellUnavailable(powerShell
                    ? 'The configured PowerShell 7 executable could not start for list_jobs. Check its absolute path and permissions.'
                    : 'PowerShell 7 is unavailable for list_jobs. Put pwsh on PATH or pass the absolute path to its executable.');
            }
            case 'list_results':
                return listResults(results, resultCursors, args);
            case 'read_result': {
                if (Object.keys(args).some(key => !['name', 'offset', 'fileVersion'].includes(key)) || !validResultName(args.name)) {
                    throw new ToolInputError('Select a single .json, .jsonl, .txt or .md result basename.');
                }
                const ranged = Object.hasOwn(args, 'offset');
                if (ranged && (!Number.isSafeInteger(args.offset) || args.offset < 0) ||
                    (!ranged && Object.hasOwn(args, 'fileVersion')) ||
                    (args.offset > 0 || Object.hasOwn(args, 'fileVersion')) &&
                    (typeof args.fileVersion !== 'string' || !/^[a-f0-9]{64}$/.test(args.fileVersion))) {
                    throw new ToolInputError('Start at offset 0. Continue with the returned byte offset and fileVersion.');
                }
                const selected = path.join(results, args.name);
                try {
                    const selectedFile = await lstat(selected, { bigint: true });
                    if (!selectedFile.isFile()) throw new LocalTextError('not_regular_file', 'Select a regular result file.');
                    const filename = await realpath(selected);
                    if (path.dirname(filename) !== results || !validResultName(path.basename(filename))) throw new LocalTextError('file_changed', 'The result no longer resolves within its directory.');
                    const content = ranged ? await readResultPart(filename, selectedFile, args.offset, args.fileVersion) :
                        { text: await localText(filename, maxResultBytes, selectedFile) };
                    return { name: path.basename(filename), ...content, trust: 'untrusted_local_result' };
                } catch (error) {
                    if (error.code === 'ENOENT') throw new LocalTextError('file_not_found', 'The named result file is unavailable.');
                    if (error.code === 'EACCES' || error.code === 'EPERM') {
                        throw new LocalTextError('file_unreadable', 'The named result file could not be read.');
                    }
                    throw error;
                }
            }
            default: throw Error('Unknown MCP tool.');
        }
    }

    const durable=await provisionTasks(process.env.LEGATUS_MCP_TASK_DIR,checkpoints,results);
    const inFlight=new Map();
    const serverInfo={name:'legatus-mcp',version:legatusVersion};
    const discovered=[modernVersion],supported=[...discovered,...versions];
    const extensions={[taskExtension]:{}};
    // Legacy task IDs live only on this connection. The accepted API ID is the restart key.
    const tasks=new Map();
    let protocolVersion,canTask=false;
    const prune=()=>{ for(const [id,t] of tasks) if(performance.now()>=t.expires) tasks.delete(id); };
    async function request(message,signal,inline=false) {
        signal?.throwIfAborted();
        const validId = typeof message?.id === 'string' || Number.isSafeInteger(message?.id);
        if (!recordObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
            !message.method || (Object.hasOwn(message, 'id') && !validId) ||
            Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error')) {
            return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
        }
        if (!Object.hasOwn(message, 'id')) {
            if (message.method==='notifications/cancelled' && recordObject(message.params)) {
                const entry=inFlight.get(message.params.requestId);
                const version=message.params._meta?.[metaName('protocolVersion')];
                if(entry && entry.version===version) entry.controller.abort();
            }
            if (message.method==='notifications/initialized' && protocolVersion && !monitorStarted) {
                monitorStarted=true;
                if (maintenance) stopMonitor=await maintenance.monitor(note=>levels.indexOf(logLevel)<=levels.indexOf('notice')
                    ? emit({jsonrpc:'2.0',method:'notifications/message',params:{level:'notice',logger:'updates',data:note}})
                    : false,initial).catch(()=>{});
            }
            return;
        }
        const id = message.id;
        const meta=message.params?._meta, requestVersion=meta?.[metaName('protocolVersion')];
        const modern=requestVersion===modernVersion;
        const reply = result => ({ jsonrpc: '2.0', id, result:modern?
            {resultType:'complete',...result,_meta:{...result._meta,[metaName('serverInfo')]:serverInfo}}:result });
        const rpcError = (code, message, data) => ({ jsonrpc: '2.0', id, error: { code, message, data } });
        if (Object.hasOwn(message, 'params') && !recordObject(message.params) ||
            meta!==undefined && !recordObject(meta)) return rpcError(-32602, 'Expected named parameters and metadata.');
        // Protocol versions are opaque strings. A recognizable modern error
        // lets the caller retry even when a future client uses another syntax.
        // Legacy revisions cannot answer server/discover.
        const offers = message.method==='server/discover' ? discovered : supported;
        if (requestVersion!==undefined && !offers.includes(requestVersion)) {
            if(typeof requestVersion!=='string' || !requestVersion.trim())
                return rpcError(-32602,'Malformed protocol version.');
            return rpcError(-32022, 'Unsupported protocol version', { supported:offers, requested: requestVersion });
        }
        if (!modern && (message.method==='server/discover' || requestVersion!==undefined && requestVersion!==protocolVersion ||
            meta && Object.hasOwn(meta,metaName('clientCapabilities')))) {
            return rpcError(-32602,'Use per-request metadata for modern requests or negotiate a legacy connection.');
        }
        const caps=meta?.[metaName('clientCapabilities')],info=meta?.[metaName('clientInfo')];
        const wantsTasks=modern && recordObject(caps?.extensions?.[taskExtension]);
        if (modern) {
            if(!recordObject(caps) || info!==undefined && !validInfo(info) ||
                caps.extensions!==undefined && (!recordObject(caps.extensions) || !Object.values(caps.extensions).every(recordObject)) ||
                meta[metaName('logLevel')]!==undefined && !levels.includes(meta[metaName('logLevel')]))
                return rpcError(-32602,'Supply valid client capabilities and optional identification on each request.');
            if(message.method==='server/discover') return reply({...discoveryCache,supportedVersions:discovered,
                capabilities:{tools:{},...(durable?{extensions}:{})},
                instructions:'Read-only workbench. Checkpoints do not attest to remote status. Use the original API ID for recovery. Use update_status to check this connection and cached notices.'});
            if(['tasks/get','tasks/update','tasks/cancel'].includes(message.method)){
                if(!wantsTasks) return rpcError(-32021,'Missing required client capability',{requiredCapabilities:{extensions}});
                if(!durable) return rpcError(-32601,'Task extension unavailable.');
                if(message.method==='tasks/update' && !recordObject(message.params.inputResponses))
                    return rpcError(-32602,'Expected an inputResponses map.');
                try {
                    const item=await durable.access(message.params.taskId,message.method==='tasks/cancel');
                    if(!item) return rpcError(-32602,'Unknown or expired task.');
                    return reply(message.method==='tasks/get'?item:{});
                } catch { return rpcError(-32603,'Cannot verify the local task store.'); }
            }
        }
        if (!modern && message.method === 'initialize' && !protocolVersion) {
            const { protocolVersion: requested, clientInfo, capabilities } = message.params ?? {};
            if (typeof requested !== 'string' || !requested) return rpcError(-32602, 'Supply a protocolVersion for initialization.');
            if (!recordObject(clientInfo) || typeof clientInfo.name !== 'string' || !clientInfo.name.trim() ||
                typeof clientInfo.version !== 'string' || !clientInfo.version.trim() || !recordObject(capabilities)) {
                return rpcError(-32602, 'Supply a capabilities object and clientInfo with a name and version.');
            }
            protocolVersion = versions.includes(requested) ? requested : versions[0];
            canTask=Boolean((checkpoints||remoteEnabled) && protocolVersion==='2025-11-25' &&
                (capabilities.tasks===undefined || recordObject(capabilities.tasks)));
            return reply({ protocolVersion,
                serverInfo: { name: 'legatus-mcp', version: legatusVersion },
                capabilities: { tools: {}, logging: {}, ...(canTask?{tasks:{requests:{tools:{call:{}}}}}:{}) } });
        }
        if (!modern && message.method === 'ping') return reply({});
        if (!modern && protocolVersion && message.method==='logging/setLevel') {
            if(!levels.includes(message.params?.level))return rpcError(-32602,'Unknown log level.');
            logLevel=message.params.level;
            if (levels.indexOf(logLevel)<=levels.indexOf('notice')) await stopMonitor?.refresh?.();
            return reply({});
        }
        if (!modern && canTask && ['tasks/get','tasks/result'].includes(message.method)) {
            prune();
            const id=message.params?.taskId;
            const item=tasks.get(id);
            if(!item) return rpcError(-32602,'Unknown or expired local task. Resume with the original API ID.');
            if(message.method==='tasks/get')return reply({...item.task});
            const result=await item.done;
            return reply({...result,_meta:{'io.modelcontextprotocol/related-task':{taskId:id}}});
        }
        if ((modern || protocolVersion) && message.method === 'tools/list') {
            if (message.params && Object.hasOwn(message.params, 'cursor')) return rpcError(-32602, 'Unknown or invalid tools/list cursor.');
            return reply({ ...(modern?discoveryCache:{}), tools:!modern && canTask ? tools.map(t=>['list_jobs','recover_remote'].includes(t.name)
                ? {...t,execution:{taskSupport:'optional'}} : t) : tools });
        }
        if ((modern || protocolVersion) && message.method === 'tools/call') {
            const params = message.params;
            if (typeof params?.name !== 'string' || !params.name ||
                (Object.hasOwn(params, 'arguments') && !recordObject(params.arguments))) {
                return rpcError(-32602, 'Expected a tool name and optional named arguments.');
            }
            if (!tools.some(tool => tool.name === params.name)) return rpcError(-32602, 'Unknown MCP tool.');
            try {
                if(modern && Object.hasOwn(params,'task')) return rpcError(-32602,'Legacy task options do not apply.');
                if(!inline && durable && wantsTasks && params.name==='list_jobs'){
                    const task=await durable.start(async signal=>(await request(message,signal,true))?.result);
                    if(!task) return rpcError(-32000,'Checkpoint task capacity reached. Retry without the task extension.');
                    return reply({resultType:'task',...task});
                }
                if(Object.hasOwn(params,'task')) {
                    if(!canTask || !['list_jobs','recover_remote'].includes(params.name))return rpcError(-32601,'Task mode unavailable for this call.');
                    const {task,...normal}=params;
                    if(!recordObject(task)||Object.keys(task).some(k=>k!=='ttl')||
                        task.ttl!==undefined && (!Number.isSafeInteger(task.ttl)||task.ttl<0))
                        return rpcError(-32602,'Invalid task options.');
                    prune();
                    if(tasks.size>=24 || [...tasks.values()].filter(t=>t.task.status==='working').length>=2)
                        return rpcError(-32000,'Local task capacity reached. Use a normal checkpoint read.');
                    const taskId=randomUUID(),now=new Date().toISOString();
                    const item={task:{taskId,status:'working',createdAt:now,lastUpdatedAt:now,ttl:120000,pollInterval:1500},
                        expires:performance.now()+120000};
                    tasks.set(taskId,item);
                    const finish=result=>{
                        item.task.status=result.isError?'failed':'completed';
                        item.task.lastUpdatedAt=new Date().toISOString();
                        item.task.statusMessage=params.name==='recover_remote'?'Remote read finished. Inspect result status and handoff separately.':'Local checkpoint scan only. Remote execution is unverified.';
                        return result;
                    };
                    const failed={isError:true,content:[{type:'text',text:'Task failed. Check identity and read permissions.'}]};
                    item.done=request({...message,params:normal}).then(r=>finish(r?.result??failed),()=>finish(failed));
                    return reply({task:{...item.task},_meta:{'io.modelcontextprotocol/related-task':{taskId}}});
                }
                const result = await callTool(params,signal);
                return reply({ content: [{ type: 'text', text: JSON.stringify(result) }] });
            } catch (error) {
                if (error instanceof LocalTextError) {
                    const structuredContent = { code: error.code, message: error.message, ...error.details };
                    return reply({ isError: true, structuredContent,
                        content: [{ type: 'text', text: JSON.stringify(structuredContent) }] });
                }
                const [code, message] = error instanceof ToolInputError ? ['invalid_tool_input', error.message] :
                    error instanceof PowerShellUnavailable ? ['powershell_unavailable', error.message] :
                    ['tool_execution_failed', 'Action failed. Check its input and the configured local directory or PowerShell path.'];
                return reply({ isError: true, structuredContent: { code, message }, content: [{ type: 'text', text: message }] });
            }
        }
        return rpcError(-32601, 'Method not available');
    }

    async function dispatch(message,signal) {
        if (!Array.isArray(message)) {
            if(signal?.aborted) return;
            const response = await request(message,signal);
            if(signal?.aborted) return;
            if (response?.result && (message.method==='server/discover' ||
                response.result.serverInfo && message.method==='initialize')) {
                if (!maintenance) response.result.instructions = 'Update diagnostics unavailable. Reinstall the updater to restore maintenance capabilities.';
                else {
                    let attempted = false, writeError;
                    initial = await maintenance.startup({ protocol:true, deliver:async note => {
                        attempted = true;
                        response.result.instructions = [response.result.instructions,note].filter(Boolean).join(' ');
                        try { await emit(response); } catch (error) { writeError = error; return false; }
                    }});
                    if (writeError) throw writeError;
                    if (attempted) return;
                }
            }
            if (response) await emit(response);
            return;
        }
        if (!batchVersions.has(protocolVersion) || !message.length || message.length > maxBatchRequests ||
            message.some(m=>m?.params?._meta?.[metaName('protocolVersion')]===modernVersion)) {
            await emit({ jsonrpc: '2.0', id: null, error: { code: -32600,
                message: 'Batch requires a compatible initialized protocol and 1–32 entries.' } });
            return;
        }
        const replies = [];
        for (const member of message) {
            const response = await request(member);
            if (response) replies.push(response);
        }
        if (replies.length) await emit(replies);
    }

    // Keep progress queries live while a result waiter or a slow read holds stdin.
    // Ordinary calls stay ordered. Waiting for the same task never re-dispatches it.
    const waiters=new Set();
    let lane=Promise.resolve(), pendingReads=0, failedWrite;
    async function route(message) {
        if(failedWrite) throw failedWrite;
        const method=message?.method;
        const version=message?.params?._meta?.[metaName('protocolVersion')];
        const tracked=async (prior=Promise.resolve())=>{
            if(!Object.hasOwn(message,'id')) return dispatch(message);
            if(inFlight.has(message.id)) return emit({jsonrpc:'2.0',id:message.id,
                error:{code:-32600,message:'Request ID already in progress.'}});
            const controller=new AbortController();
            inFlight.set(message.id,{version,controller});
            try { await prior; await dispatch(message,controller.signal); }
            finally { inFlight.delete(message.id); }
        };
        if(version===undefined && !Array.isArray(message) && method==='tasks/result' && canTask && Object.hasOwn(message,'id')){
            if(waiters.size>=32) return emit({jsonrpc:'2.0',id:message.id,
                error:{code:-32000,message:'Too many result waiters. Use tasks/get and retain your task ID.'}});
            const work=tracked().catch(error=>{failedWrite=error;}).finally(()=>waiters.delete(work));
            waiters.add(work);
            return;
        }
        const read=method==='tools/call' && ['list_jobs','recover_remote'].includes(message.params?.name) &&
            !Object.hasOwn(message.params,'task');
        if((protocolVersion || version===modernVersion) && !Array.isArray(message) && (read || pendingReads && method==='tools/call' && !message.params?.task)){
            if(pendingReads>=16) {
                if(Object.hasOwn(message,'id')) await emit({jsonrpc:'2.0',id:message.id,
                    error:{code:-32000,message:'Too many pending calls. Wait for the current reads.'}});
                return;
            }
            pendingReads++;
            lane=tracked(lane).catch(error=>{failedWrite=error;}).finally(()=>{pendingReads--;});
            return;
        }
        return dispatch(message);
    }

    let parts = [];
    let bytes = 0;
    let oversized = false;
    function collect(part) {
        if (oversized) return;
        bytes += part.length;
        if (bytes > maxMessageBytes) {
            oversized = true;
            parts = [];
        } else parts.push(part);
    }
    for await (const chunk of process.stdin) {
        let start = 0;
        for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
            collect(chunk.subarray(start, end));
            const line = oversized ? undefined : Buffer.concat(parts, bytes);
            parts = [];
            bytes = 0;
            oversized = false;
            start = end + 1;
            if (!line) {
                await emit({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'MCP message exceeded the local byte limit.' } });
                continue;
            }
            if (line.every(byte => byte === 9 || byte === 13 || byte === 32)) continue;
            let message;
            try { message = parseApiJson(line); }
            catch {
                await emit({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
                continue;
            }
            await route(message);
        }
        if (chunk.length > start) collect(chunk.subarray(start));
    }
    await Promise.all([lane,...waiters]);
    await durable?.drain();
    if(failedWrite) throw failedWrite;
}

const [checkpointDir, resultDir, explicitPowerShell, ...unexpected] = process.argv.slice(2);
async function configuredDirectory(directory) {
    if (!directory) return null;
    if (!path.isAbsolute(directory)) throw Error('Pass absolute paths for local directories.');
    const canonical = await realpath(directory);
    if (!(await stat(canonical)).isDirectory()) throw Error('Configured path must be a directory.');
    return canonical;
}

if(process.argv[1] && await realpath(process.argv[1]).catch(()=>null)===await realpath(fileURLToPath(import.meta.url))) try {
    if (unexpected.length) throw Error('Supply checkpoint directory, result directory and optional PowerShell executable.');
    if (explicitPowerShell && !path.isAbsolute(explicitPowerShell)) throw Error('PowerShell path must be absolute.');
    await serve(await configuredDirectory(checkpointDir), await configuredDirectory(resultDir), explicitPowerShell);
} catch (error) {
    process.stderr.write('Legatus MCP: ' + error.message + '\n');
    process.exitCode = 1;
}
