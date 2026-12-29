// Release-only agreement check. The fixture is shared byte-for-byte, not by retokenizing pieces.
import {createInterface} from 'node:readline';
import {lockedBackup,decode,sha256,encodings,inputLimit} from '../tokenizer-engine.mjs';
import assert from 'node:assert/strict';

const runtime=await lockedBackup();
const codecs=encodings.map(name=>runtime.codec(name));
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of input) {
    const bytes=Buffer.from(line,'base64');
    assert.ok(bytes.length<=inputLimit && bytes.toString('base64')===line);
    const text=decode(bytes);
    const observations=codecs.map((codec,index)=>{
        const ids=codec.encode(text);
        const packed=Buffer.alloc(ids.length*4);
        for(let i=0;i<ids.length;i++) packed.writeUInt32LE(ids[i],i*4);
        assert.equal(codec.count(text),ids.length);
        return [encodings[index],ids.length,sha256(packed)];
    });
    console.log(JSON.stringify([sha256(bytes),observations]));
}
