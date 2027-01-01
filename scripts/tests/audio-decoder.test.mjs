import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod,mkdtemp,rename,writeFile,rm,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {decoderInfo,selectDecoder,decodeAudio,decoderBanner,decoderFixture} from '../update/audio-decoder.mjs';
import {verifyAudio} from '../openai-audio-check.mjs';
import {discover} from '../openai-workbench.mjs';

test('Decoder paths come from the host, exclude relative searches, and keep an invalid override terminal',async()=>{
    assert.equal((await decoderInfo({env:{PATH:'.'}})).state,'unavailable');
    const env={PATH:process.env.PATH,LEGATUS_FFMPEG_EXECUTABLE:'my-tool'};
    assert.equal((await selectDecoder(env)).reason,'invalid-explicit-path');
    assert.equal((await selectDecoder({...env,LEGATUS_FFMPEG_SHA256:'bad'})).reason,'invalid-sha256-pin');
    assert.equal(discover('ffprobe',1,{readOnly:true}).matches[0].action,'audio.decoder');
    assert.equal(discover('FFmpeg',1,{readOnly:true}).matches[0].action,'audio.decoder');
    for(const q of ['ffmpeg.wasm','Mediabunny'])for(const readOnly of [false,true]){
        const found=discover(q,6,{readOnly}).matches.map(row=>row.action);
        assert.ok(found.includes('audio.verify') && found.includes('audio.decoder'));
    }
    await assert.rejects(verifyAudio({file:'fixture',format:'wav',command:process.execPath}),/Use file/);
});

test('Equal size replacements and mismatched pins cannot reuse a decoder observation',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-ff-'));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
    const file=join(dir,process.platform==='win32'?'ffmpeg.exe':'ffmpeg');
    await writeFile(file,'not a binary',{mode:0o700});
    const env={LEGATUS_FFMPEG_EXECUTABLE:file};
    const ref=await selectDecoder(env);
    assert.equal(ref.sha256,createHash('sha256').update('not a binary').digest('hex'));
    assert.equal((await decoderInfo({env,probe:false})).state,'observed-only');
    await rename(file,file+'.first');
    await writeFile(file,'NOT a binary',{mode:0o700});
    const sample=decoderFixture();
    assert.equal((await decodeAudio(sample.wav,'wav',ref)).reason,'executable-changed');
    assert.equal((await selectDecoder({...env,LEGATUS_FFMPEG_SHA256:ref.sha256})).reason,'sha256-mismatch');
    assert.equal(await readFile(file,'utf8'),'NOT a binary');
    if(process.platform!=='win32'){
        await chmod(file,0o707);
        assert.equal((await selectDecoder(env)).reason,'world-writable-executable');
    }
});

test('A known WAV, one distribution version and its licence are distinct from playback evidence',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'legatus-řeč-'));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
    const {pcm,wav}=decoderFixture();
    assert.equal(pcm.length,4800);
    assert.equal(createHash('sha256').update(pcm).digest('hex'),'4f722a17f096f148b449066d7e329b7092ce99de08ef13f9bae16aeb4703753a');
    assert.deepEqual(wav.subarray(44),pcm);
    const file=join(dir,'test.wav');
    await writeFile(file,wav);
    assert.equal((await verifyAudio({file,format:'wav'})).state,'structure-only');
    assert.equal(decoderBanner('ffprobe version 9.1'),null);
    assert.deepEqual(decoderBanner('ffmpeg version n9.1-68-g08fe207199-20261228\n',
        'GNU General Public License as published by\r\nthe Free Software Foundation; either version 3 of the License'),{
        version:'9.1',build:'n9.1-68-g08fe207199-20261228',distributionLicense:'GPL-3.0-or-later'
    });
    assert.equal(decoderBanner('ffmpeg version 9.1','unknown').distributionLicense,'unverified');
    assert.equal(decoderBanner('ffmpeg version N-121658-g757fe04').version,null);
    assert.equal(decoderBanner('ffmpeg version 7.1.1','GNU Lesser General Public License ... either version 2.1 of the License')
        .distributionLicense,'LGPL-2.1-or-later');
});
