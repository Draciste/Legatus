// Read-only per-volume observations. Never use these to relax an ownership check.
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const here = fileURLToPath(import.meta.url);
const codeOf = error => /^[A-Z0-9_]{2,52}$/.test(error?.code) ? error.code : 'UNKNOWN';
export function identityAdvice({state, node, libuv, platform, architecture, phase, location, code}) {
    const prefix = platform+' '+architecture+', Node '+node+', libuv '+libuv+', '+phase+' ('+location+'): ';
    if (state === 'path-device-zero') {
        return prefix + 'stat and lstat reported device 0, but the open handle reported another device. ' +
            'Select a patched Node LTS, start a new process and recheck this volume. ' +
            'If this persists, check the volume or share with its owner.';
    }
    if (state === 'inconsistent') return prefix + 'file metadata changed or disagreed. Check the target and filesystem before retrying.';
    return prefix + 'could not check file identity (' + (code ?? 'unverified') + '). Check access and the target volume.';
}

// Numeric inodes can lose precision. Include numeric observations for comparison,
// but never infer identity without exact nonzero inode values.
export async function inspectFileIdentity(file = here, phase = 'runtime', {directory = false, io = fs} = {}) {
    const observations = {number: [], bigint: []};
    const result = {
        state:'unverified', phase, node:process.versions.node, libuv:process.versions.uv,
        platform:process.platform, architecture:process.arch, osRelease:os.release(), observations,
        location:process.platform === 'win32' && /^[/\\]{2}[^?.]/.test(String(file)) ? 'UNC' : 'local-or-mounted',
        sample:directory ? 'directory' : 'regular-file'
    };
    const valid = stat => directory ? stat.isDirectory() : stat.isFile();
    let handle;
    try {
        const first = await io.lstat(file, {bigint:true});
        if (!valid(first)) throw Object.assign(Error(), {code:'UNEXPECTED_FILE_TYPE'});
        handle = await io.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        for (const bigint of [false, true]) {
            let reference;
            for (let i=0; i<3; i++) {
                const a = await io.stat(file,{bigint}), b = await io.lstat(file,{bigint}), c = await handle.stat({bigint});
                if (![a,b,c].every(valid)) throw Object.assign(Error(), {code:'FILE_TYPE_CHANGED'});
                reference ??= c;
                const same = k => a[k] === b[k] && b[k] === c[k] && c[k] === reference[k] && (!bigint || a[k] === first[k]);
                observations[bigint ? 'bigint' : 'number'].push({
                    device:same('dev'), inode:same('ino') && c.ino !== (bigint ? 0n : 0), size:same('size'),
                    zeroPathDevice:a.dev === b.dev && BigInt(a.dev) === 0n && BigInt(c.dev) !== 0n &&
                        c.dev === reference.dev && (!bigint || first.dev === 0n)
                });
            }
        }
        const rows = [...observations.number,...observations.bigint];
        result.state = rows.every(r=>r.device && r.inode && r.size) ? 'consistent' :
            rows.every(r=>r.zeroPathDevice && r.inode && r.size) ? 'path-device-zero' : 'inconsistent';
    } catch (error) {
        result.code = codeOf(error);
    } finally {
        if (handle) try { await handle.close(); } catch (error) {
            result.cleanupCode = codeOf(error);
            if (result.state === 'consistent') result.state = 'unverified';
        }
    }
    if (result.state !== 'consistent') result.next = identityAdvice(result);
    return result;
}

export function requireIdentity(observed) {
    if (observed.state !== 'consistent') {
        throw Object.assign(Error(observed.next), {code:'RUNTIME_FILE_IDENTITY', observed, phase:observed.phase});
    }
    return observed;
}

// A mapped volume need not behave like the directory containing the program.
// Check a zero path device before reserving any name on that destination.
export async function checkOutputVolume(parent, phase = 'output-reservation') {
    if (process.platform !== 'win32') return;
    const directory = await fs.realpath(parent);
    const st = await fs.lstat(directory, {bigint:true});
    if (st.dev === 0n) requireIdentity(await inspectFileIdentity(directory, phase, {directory:true}));
}
export async function inspectRuntimeVolumes(phase) {
    const installation = await inspectFileIdentity(here, phase);
    const temporary = process.platform === 'win32'
        ? await inspectFileIdentity(await fs.realpath(os.tmpdir()).catch(()=>os.tmpdir()), phase+'-temporary', {directory:true})
        : undefined;
    return {installation, temporary, ready:installation.state === 'consistent' && (!temporary || temporary.state === 'consistent')};
}

export function identityFailure(error) {
    if (error?.code !== 'RUNTIME_FILE_IDENTITY' || !error.observed?.phase) return {};
    return {localCode:error.code, fileIdentity:error.observed, next:error.observed.next};
}

// Installer preflight runs independently of the SDK under the exact selected Node.
if (import.meta.main ?? (process.argv[1] && await fs.realpath(process.argv[1]).catch(()=>null) === here)) {
    const volumes = await inspectRuntimeVolumes('installer');
    try {
        requireIdentity(volumes.installation);
        if (volumes.temporary) requireIdentity(volumes.temporary);
        if (process.argv[2] && process.platform === 'win32') {
            let parent = path.resolve(process.argv[2]);
            while (!await fs.lstat(parent).catch(e=>{if(e.code!=='ENOENT') throw e;})) {
                if (parent === path.dirname(parent)) throw Error('Cannot locate runtime destination volume.');
                parent = path.dirname(parent);
            }
            await checkOutputVolume(parent,'installer-target');
        }
        console.log(JSON.stringify(volumes));
    } catch (error) {
        process.exitCode = 1;
        console.log(JSON.stringify({ready:false, message:error.message, ...identityFailure(error)}));
    }
}
