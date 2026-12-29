// Compare published rules, never infer an account grant or a usable rate.
import {createHash} from 'node:crypto';

export const sourceEvidence=Symbol('Legatus public rule observation');
export const sha=value=>createHash('sha256').update(value).digest('hex');
const fingerprint=values=>sha(JSON.stringify(values));
const words=text=>text.replace(/\s+/g,' ').trim();
const same=(a,b)=>a.length===b.length && new Set(a).size===b.length && a.every(x=>b.includes(x));
const assert=(ok)=>{if(!ok)throw Error('Unrecognized public reference format.');};
const textOf=html=>words(html.replace(/<[^<>]*>/g,' ').replace(/&(?:nbsp|#160);/g,' ')
    .replace(/&amp;/g,'&').replace(/&(?:#39|apos);/g,"'").replace(/&quot;/g,'"'));

// An unfamiliar layout can only request review. Keep two independent checks:
// the reviewed article text and the decisions we actually make from it.
export function termSnapshot(html,policy){
    const articles=html.split(/<article\b[^>]*>/i);
    assert(articles.length===2 && articles[1].split(/<\/article>/i).length===2);
    const article=articles[1].split(/<\/article>/i)[0];
    const text=textOf(article).replace(/\bUpdated: (?:\d+|an?|one) (?:minute|hour|day|week|month|year)s? ago\b/i,'').replace(/\s+/g,' ');
    assert(text.includes('OpenAI') && text.length>100);
    const models=[...article.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(m=>textOf(m[1]));
    const header=['1M token group for Launch and Grow (250K for Build):',
        '10M token group for Launch and Grow (2.5M for Build):'];
    const excluded='gpt-4.5-preview-2025-02-27 (deprecated and shut down as of 7/14/25)';
    const groups=header.map((name,i)=>{
        const start=models.indexOf(name);
        if(start<0||models.lastIndexOf(name)!==start)return false;
        const ids=[];
        for(const row of models.slice(start+1)){
            if(row===excluded && i===0)continue;
            if(!/^[a-z0-9][\w.-]{0,126}$/.test(row))break;
            ids.push(row);
        }
        return same(ids,policy.groups[i?'second':'first']);
    });
    const includes=phrase=>text.includes(phrase);
    const checks={
        groups:groups.every(Boolean),
        ceilings:header.every(includes) && includes('250,000 tokens for the first group and 2.5 million for the second')
            && includes('1 million tokens for the first group and 10 million for the second'),
        exclusions:includes('Fine-tuned models, fine-tuning training, evals, and tool use are not included.'),
        balance:includes('positive account balance'),
        scope:includes('only usage on those projects would qualify'),
        wholeRequest:includes('that entire request is billed at normal rates.'),
        reset:includes('resets at 00:00 UTC each day.')
    };
    return {textSha256:sha(text),checks};
}

const modes=new Map([['Standard pricing data','standard'],['Fast pricing data','fast'],
    ['Ultrafast pricing data','ultrafast'],['Batch pricing data','batch'],['Batch','batch'],['Flex','flex']]);
const cells=s=>s.slice(1,-1).split('|').map(words);
const tag=key=>key.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/-$/,'');
const describe=s=>[...s.matchAll(/\b(residency|regional|region|fedramp|country|promotional|private inference|context|cache|tool|batch|flex|ultrafast|fast|discount|storage)\b/gi)]
    .map(x=>tag(x[0])).sort();

// A change in the structure, unidentified cell or prose must never look
// like a verified, unaffected rate. Only opaque digests travel with the code.
export function priceSnapshot(markdown){
    assert(markdown.startsWith('# Pricing')&&markdown.length>100);
    const tables=[],prose=[],topics=new Map();
    let mode='other',fields,current,header,rows=0;
    for(const raw of markdown.split('\n')){
        const line=raw.trim();
        if(!line.startsWith('|')){
            current=null;
            if(!line)continue;
            if(line.startsWith('#'))mode=modes.get(line.replace(/^#+\s+/,''))??'other';
            const normalized=words(line);
            const categories=new Set(describe(normalized));
            for(const k of categories){
                if(!topics.has(k))topics.set(k,[]);
                topics.get(k).push(normalized);
            }
            prose.push(normalized);
            continue;
        }
        assert(line.endsWith('|') && line.length<16384);
        const row=cells(line);
        if(!current){
            header=row.map(tag);
            const id=header[0]==='tool'?'tool':'model';
            const at=header.indexOf(id);
            if(at<0||!header.every(x=>x&&x.length<64)||new Set(header).size!==header.length)return null;
            fields=header.map((x,i)=>i===at||['category','modality','details','use-case'].includes(x)?null:x);
            current={mode,id,at,header,rows:Object.create(null)};
            tables.push(current);
            continue;
        }
        if(row.every(x=>/^:?-+:?$/.test(x)))continue;
        if(row.length!==header.length||!row[current.at])return null;
        const key=fingerprint(row.filter((_,i)=>!fields[i]));
        const canonical=row[current.at].replace(/ \((?:(?:short|long) context|<272K context length)\)$/i,'');
        // The pricing article displays Whisper under its product label.
        // The public model identifier is documented at /api/docs/models/whisper-1.
        const name=current.id==='tool'?tag(canonical):canonical==='Whisper'?'whisper-1':
            /^[a-z0-9][a-z0-9._-]+$/.test(canonical)?canonical:null;
        if(!name||name.length>90||current.rows[key]||++rows>2048)return null;
        current.rows[key]=[name,...row.map((v,i)=>fields[i]?sha(v):null)];
    }
    const topicHashes=Object.fromEntries([...topics].map(([k,v])=>[k,fingerprint(v)]));
    return {prose:fingerprint(prose),topics:topicHashes,tables};
}

export function priceChanges(reference,markdown){
    const fresh=priceSnapshot(markdown),changes=[];
    const broad=(reason,dimensions=[])=>({broad:true,reason,dimensions,changes:[]});
    if(!fresh||!reference||reference.tables.length!==fresh.tables.length)return broad('format');
    let all=false;
    const dimensions=new Set();
    if(reference.prose!==fresh.prose){
        all=true;
        const topics=new Set([...Object.keys(reference.topics),...Object.keys(fresh.topics)]);
        dimensions.add('terms');
        for(const k of topics)if(reference.topics[k]!==fresh.topics[k])dimensions.add(k);
    }
    for(const [i,t] of reference.tables.entries()){
        const observed=fresh.tables[i];
        if(observed.mode!==t.mode||observed.id!==t.id||!t.header.every((x,j)=>x===observed.header[j])||
            t.header.length!==observed.header.length)return broad('table');
        for(const key of new Set([...Object.keys(t.rows),...Object.keys(observed.rows)])){
            const a=t.rows[key],b=observed.rows[key];
            const changed=t.header.filter((_,j)=>a?.[j+1]!==b?.[j+1] && (a?.[j+1]||b?.[j+1]));
            if(!changed.length)continue;
            // Do not display a name that did not come from the reviewed table.
            if(!a)all=true;
            changes.push({table:i+1,mode:t.mode,kind:t.id,name:a?.[0]??null,fields:changed,
                change:!a?'added':!b?'missing':'changed'});
            if(changes.length>64)return broad('many-rows');
            dimensions.add(t.id);
            for(const f of changed)dimensions.add(f);
        }
    }
    if(!all&&!changes.length)return broad('markup');
    return {broad:all,dimensions:[...dimensions],changes};
}
