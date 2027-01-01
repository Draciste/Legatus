// Acquisition is separate from processing. Only the exact npm tarballs in the
// release lock are accepted; never unpack archive paths into a filesystem.
import {createHash} from 'node:crypto';
import * as zlib from 'node:zlib';
import {readFileSync} from 'node:fs';
import {mediaHash, mediaFault} from './portable-media.mjs';

// Keep stderr clean on Node 22.0, where importing JSON emits a warning.
const lock=JSON.parse(readFileSync(new URL('./portable-media-lock.json',import.meta.url),'utf8'));
const packages=Object.values(lock.packages);
export const pinnedFiles=packages.flatMap(pkg=>pkg.files);
function requireMatch(ok,what){
    if(!ok)throw mediaFault('MEDIA_PACK_INTEGRITY','Invalid pinned media '+what+'.');
}
export function checkBytes(bytes,spec){
    requireMatch(bytes?.length===spec.bytes && mediaHash(bytes)===spec.sha256,'file '+spec.file);
    return bytes;
}

async function download(pkg) {
    requireMatch(pkg.url==='https://registry.npmjs.org/'+pkg.name+'/-/'+pkg.name.split('/').pop()+'-'+pkg.version+'.tgz','source');
    const signal=AbortSignal.timeout(240000);
    const response=await fetch(pkg.url,{redirect:'error',credentials:'omit',signal});
    const cap=80*1024**2;
    if(response.status!==200 || Number(response.headers.get('content-length'))>cap){
        await response.body?.cancel();
        throw mediaFault('MEDIA_PACK_DOWNLOAD','Unexpected npm response for '+pkg.name+' ('+response.status+').');
    }
    const chunks=[];
    const digest=createHash('sha512');
    let bytes=0;
    for await(const part of response.body){
        bytes+=part.byteLength;
        if(bytes>cap)throw mediaFault('MEDIA_PACK_DOWNLOAD','Exceeded the media package download limit.');
        digest.update(part);
        chunks.push(part);
    }
    requireMatch('sha512-'+digest.digest('base64')===pkg.integrity,'npm integrity for '+pkg.name);
    return Buffer.concat(chunks,bytes);
}

export async function fetchPinnedMedia() {
    const files=new Map();
    for(const pkg of packages){
        const archive=zlib.gunzipSync(await download(pkg),{maxOutputLength:160*1024**2});
        // Only reached after whole-tarball SHA-512 verification. Read ordinary
        // members at exact, known names. No tar links, scripts or npm configuration.
        for(let pos=0;pos+512<=archive.length && archive[pos]!==0;){
            const name=archive.toString('utf8',pos,pos+100).split('\0')[0];
            const length=archive.toString('ascii',pos+124,pos+136).split('\0')[0].trim();
            requireMatch(/^[0-7]+$/.test(length),'tar size');
            const n=parseInt(length,8),spec=pkg.files.find(f=>f.member===name);
            const start=pos+512;
            requireMatch(start+n<=archive.length,'tar boundary');
            if(spec){
                requireMatch([0,48].includes(archive[pos+156])&&!files.has(spec.file),'tar member');
                files.set(spec.file,Buffer.from(checkBytes(archive.subarray(start,start+n),spec)));
            }
            pos=start+Math.ceil(n/512)*512;
        }
    }
    requireMatch(files.size===pinnedFiles.length,'file inventory');
    return files;
}

// Narrow, deterministic ZIP profile for private offline transfer. A seed is
// data, never an installer. Generate expected headers from the release manifest,
// including the directory and all offsets. No general archive extraction here.
function checksum(bytes) {
    if(zlib.crc32)return zlib.crc32(bytes);
    // Node 22.0 and 22.1.
    const table=new Uint32Array(256);
    for(let i=0;i<256;i++){
        let v=i;
        for(let j=0;j<8;j++)v=(v>>>1)^((v&1)?0xedb88320:0);
        table[i]=v;
    }
    let crc=0xffffffff;
    for(const b of bytes)crc=(crc>>>8)^table[(crc^b)&255];
    return (crc^0xffffffff)>>>0;
}
function header(spec,crc,size,offset) {
    const name=Buffer.from(spec.file,'ascii');
    const local=Buffer.alloc(30+name.length);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20,4);
    local.writeUInt16LE(8,8);
    local.writeUInt16LE(33,12);
    local.writeUInt32LE(crc,14);
    local.writeUInt32LE(size,18);
    local.writeUInt32LE(spec.bytes,22);
    local.writeUInt16LE(name.length,26);
    name.copy(local,30);
    const directory=Buffer.alloc(46+name.length);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(20,4);
    local.copy(directory,6,4,30);
    directory.writeUInt32LE(offset,42);
    name.copy(directory,46);
    return {local,directory};
}
function tail(records,offset) {
    const index=Buffer.concat(records),end=Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(records.length,8);
    end.writeUInt16LE(records.length,10);
    end.writeUInt32LE(index.length,12);
    end.writeUInt32LE(offset,16);
    return Buffer.concat([index,end]);
}
export function makeSeed(files) {
    const chunks=[],records=[];
    let offset=0;
    for(const spec of pinnedFiles){
        const data=checkBytes(files.get(spec.file),spec);
        const part=zlib.deflateRawSync(data,{level:6});
        const {local,directory}=header(spec,checksum(data),part.length,offset);
        chunks.push(local,part);
        offset+=local.length+part.length;
        records.push(directory);
    }
    return Buffer.concat([...chunks,tail(records,offset)]);
}
export function unpackSeed(zip) {
    const files=new Map(),records=[];
    let offset=0;
    try{
        for(const spec of pinnedFiles){
            const size=zip.readUInt32LE(offset+18);
            const start=offset+30+spec.file.length;
            requireMatch(size>0 && start+size<=zip.length,'seed boundary');
            const {buffer,engine}=zlib.inflateRawSync(zip.subarray(start,start+size),{maxOutputLength:spec.bytes,info:true});
            requireMatch(engine.bytesWritten===size,'seed compressed length');
            const {local,directory}=header(spec,checksum(buffer),size,offset);
            requireMatch(local.equals(zip.subarray(offset,start)),'seed entry');
            files.set(spec.file,checkBytes(buffer,spec));
            records.push(directory);
            offset=start+size;
        }
        requireMatch(tail(records,offset).equals(zip.subarray(offset)),'seed index');
        return files;
    }catch{throw mediaFault('MEDIA_PACK_INTEGRITY','Expected an intact offline ZIP from the matching media export command.');}
}
