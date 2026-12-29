// UTC offsets for local previews only. No package is imported from a data update.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const zoneRevision='2026f';
export const zoneDigest='4ec7698d32806176a672b12e0b4cdcaac173d96d4be62b5349b413076a3af817';
export const zoneOrigin='https://data.iana.org/time-zones/tzdb/version';
export const validRevision=v=>typeof v==='string' && /^[1-9]\d{3}[a-z]$/.test(v);
let rules;
export function decodeZones(bytes) {
    if (createHash('sha256').update(bytes).digest('hex')!==zoneDigest)
        throw Error('Schedule data differ from the reviewed table. Verify the Legatus installation.');
    const data=JSON.parse(bytes.toString('utf8'));
    if(data.iana!==zoneRevision || data.format!==1) throw Error('Unrecognized schedule data.');
    return {start:data.fromUnix,end:data.untilUnix,
        zones:new Map(Object.entries(data.zones).map(([k,i])=>[k.toLowerCase(),data.tables[i]]))};
}
function table() {
    return rules??=decodeZones(readFileSync(new URL('./zone-data.json',import.meta.url)));
}
function lookup(seq,ts){
    let lo=0, hi=seq.length/2;
    while(lo+1<hi){
        const mid=Math.floor((lo+hi)/2);
        if(seq[mid*2]<=ts)lo=mid;
        else hi=mid;
    }
    return seq[lo*2+1];
}
function formatter(zone) {
    try {
        const format=new Intl.DateTimeFormat('en-GB',{timeZone:zone,hourCycle:'h23',year:'numeric',month:'2-digit',
            day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
        return ts=>{
            const local=Object.fromEntries(format.formatToParts(ts*1000).filter(p=>p.type!=='literal').map(p=>[p.type,+p.value]));
            return Date.UTC(local.year,local.month-1,local.day,local.hour,local.minute,local.second)/1000-ts;
        };
    } catch { return null; }
}
const safeName=zone=>typeof zone==='string'&&/^[A-Za-z][\w+./-]{0,127}$/.test(zone)&&!zone.includes('..')&&zone.toLowerCase()!=='factory';
export function acceptsZone(name) {
    if(!safeName(name))return false;
    return Boolean(table().zones.has(name.toLowerCase())||formatter(name));
}

export function previewZone(zone,hostVersion=process.versions.tz,hostLookup=formatter(zone)) {
    if(!safeName(zone)) throw Error('Supply an IANA zone name.');
    const db=table(),seq=db.zones.get(zone.toLowerCase());
    if(!seq&&!hostLookup) throw Error('Unknown IANA zone.');
    const preferHost=validRevision(hostVersion)&&hostVersion>zoneRevision;
    const bundled=ts=>seq && ts>=db.start && ts<db.end ? lookup(seq,ts) : null;
    const offset=ts=>{
        const local=bundled(ts);
        if(local!==null && (!preferHost||!hostLookup)) return local;
        if(!hostLookup) throw Error('Instant outside the supported zone data. Choose an explicit UTC instant.');
        return hostLookup(ts);
    };
    const source=ts=>bundled(ts)!==null && (!preferHost||!hostLookup)?'legatus-iana':'node-icu';
    return {
        wall: ts=>ts+offset(ts),
        inspect(ts) {
            const packaged=bundled(ts), host=hostLookup?.(ts)??null;
            const comparable=packaged!==null && host!==null;
            const chosen=source(ts);
            return {unix:ts,source:chosen,revision:chosen==='legatus-iana'?zoneRevision:hostVersion??null,
                offsetSeconds:offset(ts),hostOffsetSeconds:host,packagedOffsetSeconds:packaged,
                comparison:!comparable?'unverified':host===packaged?'agree':'differ'};
        },
        describe(now,hits=[]) {
            const values=[now,...hits.map(x=>x.unix)].map(ts=>this.inspect(ts));
            const different=values.some(x=>x.comparison==='differ');
            return {zone,packaged:zoneRevision,tableSha256:zoneDigest,host:hostVersion??null,sourceUrl:zoneOrigin,
                now:values[0],comparisonScope:'current and returned instants',
                disagreement:different,provider:'unverified',
                guidance:different?'Check the UTC instants with the provider before commitment. Keep the named zone for recurring work.'
                    :'Local preview only. Recheck future wall times after time zone or provider changes.'};
        }
    };
}
