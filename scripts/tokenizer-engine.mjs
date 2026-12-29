// The required backup runs only for an explicit count or a local qualification.
// Do not use the third-party model map, prices or chat templates as API data.
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {lstat, readFile, realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

export const encodings = Object.freeze(['o200k_base','cl100k_base','o200k_harmony']);
export const inputLimit = 32 * 1024 * 1024;
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const runtimeRoot = fileURLToPath(new URL('./agents-sdk/',import.meta.url));
const file = fileURLToPath(import.meta.url);
const readJson = async p => JSON.parse(await readFile(p,'utf8'));
const assert = ok => { if (!ok) throw Error('The required gpt-tokenizer backup is incomplete or differs from its reviewed pin. Reinstall the locked runtime.'); };
const probe = 'hello<|endoftext|>\uFEFF\r\n\0';
const vectors = {
    cl100k_base: [15339,27,91,8862,728,428,91,29,3305,319,188],
    o200k_base: [24912,27,91,419,1440,919,91,29,5574,370,188]
};
export function knownAnswer(name, ids) {
    return encodings.includes(name) && Array.isArray(ids) &&
        JSON.stringify(ids)===JSON.stringify(vectors[name] ?? vectors.o200k_base);
}
const ordinary = () => ({allowedSpecial:new Set(), disallowedSpecial:new Set()});

export async function lockedBackup(directory = runtimeRoot) {
    const root = await realpath(directory);
    const pins = await readJson(new URL('./tokenizer-files.json',import.meta.url));
    const lock = (await readJson(path.join(root,'package-lock.json'))).packages;
    const metadata = await readJson(path.join(root,'package.json'));
    const name = 'gpt-tokenizer', key = 'node_modules/' + name;
    assert(pins.name===name && pins.version && pins.integrity &&
        metadata.dependencies?.[name]===pins.version && lock['']?.dependencies?.[name]===pins.version &&
        lock[key]?.version===pins.version && lock[key]?.integrity===pins.integrity &&
        Object.hasOwn(pins.files,'package.json'));
    const dir = path.join(root,key);
    for (const [rel,expected] of Object.entries(pins.files)) {
        const part = path.join(dir,rel);
        const info = await lstat(part);
        assert(info.isFile() && info.size===expected.size && !path.relative(part,await realpath(part)) &&
            sha256(await readFile(part))===expected.sha256);
    }
    const local = createRequire(path.join(root,'package.json'));
    const pkg = await readJson(path.join(dir,'package.json'));
    assert(pkg.version===pins.version && pkg.name===name);
    function codec(encoding) {
        assert(encodings.includes(encoding));
        const rel = 'cjs/encoding/'+encoding+'.js';
        assert(Object.hasOwn(pins.files,rel) && local.resolve(name+'/encoding/'+encoding)===path.join(dir,rel));
        const impl = local(path.join(dir,rel));
        const expected = vectors[encoding] ?? vectors.o200k_base;
        assert(impl.countTokens(probe,ordinary())===expected.length &&
            knownAnswer(encoding,impl.encode(probe,ordinary())));
        return {
            encode: text => impl.encode(text,ordinary()),
            count: text => impl.countTokens(text,ordinary())
        };
    }
    return {version:pins.version,codec};
}

export async function qualifyBackup(directory) {
    const backup = await lockedBackup(directory);
    for (const name of encodings) backup.codec(name);
    const platformNote=process.platform==='win32' && process.arch==='arm64'
        ? 'Check the interpreter architecture. PyPI has no win_arm64 wheel for tiktoken 0.14.0. Use tokens.local or, for supported input up to 1 MiB, cli.tokens.'
        : null;
    return {name:'gpt-tokenizer',version:backup.version,required:true,role:'backup',encodings,
        ...(platformNote?{platformNote}:{}),
        mode:'ordinary',integrity:'verified',knownAnswers:'passed'};
}

export async function boundedInput(stream) {
    const chunks = [];
    let n=0;
    for await (const chunk of stream) {
        n+=chunk.length;
        if(n>inputLimit) throw Error('Plain text exceeds 32 MiB.');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks,n);
}

export const decode = bytes => new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);

// Private, single-use worker. Never print the input, a path or a raw exception.
if (process.argv[1] && path.resolve(process.argv[1])===file) {
    try {
        const [action,encoding,directory] = process.argv.slice(2);
        assert(action==='count' && process.argv.length===5 && encodings.includes(encoding) && path.isAbsolute(directory));
        const bytes = await boundedInput(process.stdin);
        const backup = await lockedBackup(directory);
        const tokens = backup.codec(encoding).count(decode(bytes));
        process.stdout.write(JSON.stringify({version:backup.version,encoding,bytes:bytes.length,
            sha256:sha256(bytes),tokens,peakKiB:process.resourceUsage().maxRSS}));
    } catch {
        process.stderr.write('tokenizer-backup-failed\n');
        process.exitCode = 1;
    }
}
