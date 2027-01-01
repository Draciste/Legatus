// Compare reviewed test sources and scenario content independently of runner event counts.
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';

const root=new URL('../',import.meta.url);
const read=name=>new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(new URL(name,root))).replace(/\r\n/g,'\n');
const digest=text=>createHash('sha256').update(text).digest('hex');
export function inventory(load=read){
    const files=['.github/scripts/qualify-release.py','.github/scripts/test-release.py',
        '.github/dependabot.yml',
        '.github/workflows/portability.yml',
        '.github/scripts/check-clients.py',
        '.github/scripts/check-inputs.py',
        '.github/scripts/check-media.mjs',
        '.github/scripts/check-npm.py',
        '.github/scripts/check-private.mjs',
        '.github/scripts/components.py',
        '.github/scripts/npm-trial.json',
        '.github/scripts/public-pins.mjs',
        '.github/scripts/publish-release.py',
        'scripts/mcp-clients/check.mjs',
        'scripts/mcp-clients/check.py',
        'scripts/mcp-clients/package-lock.json',
        'scripts/mcp-clients/package.json',
        'scripts/mcp-clients/requirements.in',
        'scripts/mcp-clients/requirements.txt',
        'scripts/mcp-clients/token-ids.mjs',
        'scripts/mcp-clients/tokenizer.in',
        'scripts/mcp-clients/tokenizer.txt',
        'scripts/mcp-clients/tokenizers.py',
        'scripts/verifier-inventory.py',
        'scripts/tokenizer-inventory.py',
        'scripts/zone-data.py',
        'scripts/tokenizer-files.json',
        'scripts/portable-media-lock.json','scripts/setup-portable-media.mjs',
        'scripts/portable-media-child.mjs','scripts/portable-media-source.mjs',
        'scripts/portable-media.mjs','scripts/update/portable.mjs',
        'scripts/update/media-paths.mjs','scripts/update/notice.mjs','scripts/update/process.mjs','scripts/update/cli.mjs',
        'scripts/update/inventory.mjs','scripts/update/schedule.mjs','scripts/update/managed.mjs',
        'scripts/public-pins.json',
        'scripts/zone-data.json',
        'scripts/tzdata-NOTICE.txt',
        'scripts/release-integrity.py',
        'scripts/build-release.py',
        'scripts/update/maintenance-tests.mjs','scripts/qualification-cases.json',
        'scripts/test-qualification.mjs','scripts/run-tests.mjs','scripts/qualification-recovery.mjs',
        'scripts/qualification-interfaces.mjs','scripts/render-index.mjs','scripts/qualification-portable.mjs','scripts/openai-runtime-qualification.mjs','scripts/qualification-evidence.mjs',
        ...readdirSync(new URL('scripts/tests/',root),{recursive:true}).map(s=>'scripts/tests/'+s.replaceAll('\\','/'))
            .filter(s=>/\.(?:mjs|ps1|json)$/.test(s))].sort();
    const scenarios={};
    for(const line of load('references/battlegrounds.md').split('\n')){
        if(!/^\|\s*[SO]\d/.test(line))continue;
        const cells=line.split('|').map(s=>s.trim());
        const id=cells[1];
        if(!/^[SO](?:\d\d|[1-9]\d{2,})[a-z]?$/.test(id)||Object.hasOwn(scenarios,id)||cells.length!==5||cells[4]||
            cells[2].length<10||cells[3].length<10)throw Error('Missing or ambiguous scenario '+id);
        scenarios[id]=digest(cells[2]+'\n'+cells[3]);
    }
    const ids=(prefix,count)=>Array.from({length:count},(_,i)=>prefix+String(i+1).padStart(2,'0'));
    const variants='04a 07a 08a 10a 13a 16a 17a 18a 19a 20a 21a 22a 22b 25a 27a 32a 33a 34a 35a 38a 38b 39a'.split(' ').map(s=>'S'+s);
    const expected=[...ids('S',40),...variants,...ids('O',125)];
    if(!isDeepStrictEqual(Object.keys(scenarios).sort(),expected.sort()))throw Error('Scenario inventory changed.');
    return {scenarios,sources:Object.fromEntries(files.map(name=>[name,digest(load(name))]))};
}

export function verifyEvidence(load=read,pin=JSON.parse(read('scripts/qualification-evidence.json'))){
    const actual=inventory(load);
    for(const group of ['sources','scenarios'])if(!isDeepStrictEqual(actual[group],pin[group])){
        const names=[...new Set([...Object.keys(actual[group]),...Object.keys(pin[group])])];
        throw Error('Review changed qualification '+group+': '+names.filter(k=>actual[group][k]!==pin[group][k]).join(', '));
    }
    return {reviewedSources:Object.keys(actual.sources).length,scenarioCount:Object.keys(actual.scenarios).length};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
    if(process.argv.length===3&&process.argv[2]==='--propose')console.log(JSON.stringify(inventory(),null,2));
    else console.log(JSON.stringify(verifyEvidence()));
}
