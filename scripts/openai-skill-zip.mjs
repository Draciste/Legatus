// Inspect, never install or materialize an entry. Single-volume classic ZIP,
// stored and raw deflate. Bound compressed reads and decoded bytes independently.
import {createInflateRaw} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {crc32} from './openai-crc.mjs';

function requireZip(ok) {
    if (!ok) throw Error('Incomplete, damaged or unsupported skill ZIP.');
}

export async function inspectSkillZip(file, size, signal, budget) {
    async function read(start, length) {
        requireZip(start >= 0 && start + length <= size);
        const block = Buffer.alloc(length);
        for (let at=0; at<length;) {
            signal?.throwIfAborted();
            const {bytesRead}=await file.read(block,at,length-at,start+at);
            requireZip(bytesRead);
            at+=bytesRead;
        }
        return block;
    }
    const tailSize=Math.min(size,65535+22);
    const tail=await read(size-tailSize,tailSize);
    let offset, count, end;
    for(let i=tailSize-22;i>=0;i--) {
        if(tail.readUInt32LE(i)!==0x06054b50 || i+22+tail.readUInt16LE(i+20)!==tailSize) continue;
        const n=tail.readUInt16LE(i+10), length=tail.readUInt32LE(i+12), start=tail.readUInt32LE(i+16);
        if(n && n!==65535 && tail.readUInt32LE(i+4)===0 && n===tail.readUInt16LE(i+8) &&
            length>=47*n && start>=31 && start+length===size-tailSize+i) {
            requireZip(offset===undefined);
            offset=start;
            end=start+length;
            count=n;
        }
    }
    requireZip(offset!==undefined);
    let pos=offset,total=0;
    const entries=[];
    for(let i=0;i<count;i++) {
        const c=await read(pos,46);
        const flags=c.readUInt16LE(8),method=c.readUInt16LE(10),crc=c.readUInt32LE(16);
        const packed=c.readUInt32LE(20),length=c.readUInt32LE(24),nameLength=c.readUInt16LE(28);
        const start=c.readUInt32LE(42), next=pos+46+nameLength+c.readUInt16LE(30)+c.readUInt16LE(32);
        total+=length;
        requireZip(c.readUInt32LE(0)===0x02014b50 && c.readUInt16LE(34)===0 && nameLength && next<=end &&
            !(flags & ~0x080e) && (method===8 || method===0 && packed===length) && total<=budget &&
            start+30+nameLength+packed<=offset);
        entries.push({nameAt:pos+46,nameLength,flags,method,crc,packed,length,start});
        pos=next;
    }
    requireZip(pos===end);
    entries.sort((a,b)=>a.start-b.start);
    requireZip(entries[0].start===0);
    for(const [i,e] of entries.entries()) {
        const limit=entries[i+1]?.start??offset;
        const head=await read(e.start,30);
        const data=e.start+30+e.nameLength+head.readUInt16LE(28);
        const after=data+e.packed;
        const descriptor=Boolean(e.flags & 8);
        requireZip(head.readUInt32LE(0)===0x04034b50 && head.readUInt16LE(6)===e.flags &&
            head.readUInt16LE(8)===e.method && head.readUInt16LE(26)===e.nameLength && after<=limit);
        const name=await read(e.nameAt,e.nameLength);
        requireZip(!name.includes(0) && name.equals(await read(e.start+30,e.nameLength)));
        if(e.flags & 0x800) new TextDecoder('utf-8',{fatal:true}).decode(name);
        const metadataMatches=(b,p,allowZero=false)=>[e.crc,e.packed,e.length].every((v,k)=>{
            const observed=b.readUInt32LE(p+4*k);
            return observed===v || allowZero && observed===0;
        });
        requireZip(metadataMatches(head,14,descriptor));
        if(descriptor) {
            requireZip(limit-after>=12);
            const d=await read(after,Math.min(16,limit-after));
            requireZip(metadataMatches(d,0) || d.length===16 && d.readUInt32LE(0)===0x08074b50 && metadataMatches(d,4));
        }
        let length=0,crc=0;
        async function* chunks(){
            for(let at=data;at<after;at+=65536) yield await read(at,Math.min(65536,after-at));
        }
        async function verify(stream) {
            for await(const chunk of stream) {
                signal?.throwIfAborted();
                length+=chunk.length;
                requireZip(length<=e.length);
                crc=crc32(chunk,crc);
            }
        }
        if(e.method===8) {
            const inflate=createInflateRaw();
            await pipeline(chunks(),inflate,verify,{signal});
            requireZip(inflate.bytesWritten===e.packed);
        } else await verify(chunks());
        requireZip(length===e.length && crc===e.crc);
    }
    return {integrity:'directory-and-crc-verified',entries:count,uncompressedBytes:total};
}
