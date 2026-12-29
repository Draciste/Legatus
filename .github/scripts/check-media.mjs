// Release-only. Both executables belong to the runner, never the release archive.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, writeFile, rm, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {decoderFixture} from '../../scripts/update/audio-decoder.mjs';

const [ffmpeg,ffprobe]=process.argv.slice(2);
assert.ok(isAbsolute(ffmpeg) && isAbsolute(ffprobe));
const files={LEGATUS_FFMPEG_EXECUTABLE:ffmpeg,LEGATUS_FFPROBE_EXECUTABLE:ffprobe};
const entry=fileURLToPath(new URL('../../scripts/openai-workbench.mjs',import.meta.url));
const dir=await mkdtemp(join(tmpdir(),'legatus-ff-'));
try {
    const invoke=(extra,exit=0,...args)=>{
        const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:WINDIR|SYSTEMROOT|TEMP|TMPDIR|TMP)$/i.test(k)));
        const result=spawnSync(process.execPath,[entry,...(args.length?args:['audio.decoder'])],{
            env:{...env,LEGATUS_UPDATE_MODE:'manual',CI:'1',...files,...extra},
            encoding:'utf8',timeout:45000,windowsHide:true,cwd:dir});
        assert.ifError(result.error);
        assert.equal(result.status,exit,result.stdout+result.stderr);
        return JSON.parse(result.stdout);
    };
    const seen=invoke({});
    assert.equal(seen.state,'verified-sample');
    assert.equal(seen.pair.state,'verified-sample');
    assert.equal(seen.source,await realpath(ffmpeg));
    assert.equal(seen.pair.companion.source,await realpath(ffprobe));
    assert.notEqual(seen.pair.companion.sha256,seen.sha256);
    assert.equal(seen.pair.companion.build,seen.build);
    assert.equal(seen.pair.sample.streams[0].codec_name,'pcm_s16le');
    assert.equal(seen.sample.outputSha256,'4f722a17f096f148b449066d7e329b7092ce99de08ef13f9bae16aeb4703753a');
    const pins={LEGATUS_FFMPEG_SHA256:seen.sha256,LEGATUS_FFPROBE_SHA256:seen.pair.companion.sha256};
    const mismatch=invoke({...pins,LEGATUS_FFPROBE_SHA256:seen.sha256},1);
    assert.equal(mismatch.state,'verified-sample');
    assert.equal(mismatch.pair.state,'unverified');
    assert.equal(mismatch.pair.reason,'sha256-mismatch');
    assert.equal(invoke({LEGATUS_FFPROBE_EXECUTABLE:ffmpeg},1).pair.reason,'same-executable');
    assert.equal(invoke({...pins,LEGATUS_FFMPEG_SHA256:seen.pair.companion.sha256},1).reason,'sha256-mismatch');
    const again=invoke(pins);
    assert.ok(again.pinned && again.pair.companion.pinned);
    assert.equal(again.pair.state,'verified-sample');
    const {wav}=decoderFixture();
    const file=join(dir,'vzorek 試験.wav'), plan=join(dir,'plan.json');
    await writeFile(file,wav);
    await writeFile(plan,JSON.stringify({file,format:'wav',decode:true,sha256:createHash('sha256').update(wav).digest('hex')}));
    const checked=invoke(pins,0,'audio.verify',plan);
    assert.equal(checked.state,'decoded');
    assert.equal(checked.playback.outputSha256,seen.sample.outputSha256);
    assert.equal(checked.contentVerified,false);
    console.log(JSON.stringify({version:seen.version,build:seen.build,ffmpeg:seen.sha256,ffprobe:seen.pair.companion.sha256,
        architecture:seen.binaryArchitecture,license:seen.distributionLicense,pcm:checked.playback.outputSha256}));
} finally {
    await rm(dir,{recursive:true,force:true,maxRetries:3});
}
