// File transcription is a different contract from realtime transcription.
// Do not turn a legacy timestamps or speaker-label request into plain text.
import {extname} from 'node:path';

const media=new Map(Object.entries({
    '.flac':['audio/flac','audio/x-flac'],'.wav':['audio/wav','audio/wave','audio/x-wav'],
    '.mp3':['audio/mpeg','audio/mp3'],'.mpga':['audio/mpeg'],'.mpeg':['audio/mpeg','video/mpeg'],
    '.m4a':['audio/mp4','audio/x-m4a'],'.mp4':['audio/mp4','video/mp4'],
    '.ogg':['audio/ogg','application/ogg'],'.webm':['audio/webm','video/webm']
}));

export function transcriptType(file,mime){
    const choices=media.get(extname(file).toLowerCase());
    if(!mime)return choices?.[0];
    const type=mime.toLowerCase();
    if(!(choices??[...media.values()].flat()).includes(type))
        throw Error('Use an audio upload type matching the input format, e.g. audio/wav for .wav.');
    return type;
}

const code=k=>typeof k==='string'&&/^[a-z]{2}$/.test(k);
export function checkTranscript(q){
    const {model,language,languages,keywords,timestamp_granularities:timing}=q;
    const current=/^gpt-transcribe(?:-\d{4}-\d\d-\d\d)?$/.test(model);
    const legacy=/^gpt-4o(?:-mini)?-transcribe(?:-\d{4}-\d\d-\d\d)?$/.test(model);
    const speakers=model==='gpt-4o-transcribe-diarize';
    const whisper=model==='whisper-1';
    if(/^gpt-live-transcribe(?:-|$)/.test(model))
        throw Error('Live transcription requires the Realtime transport. For file input choose gpt-transcribe.');
    if(language!==undefined&&!code(language))throw Error('Use a two-letter language hint.');
    if(current&&language!==undefined)
        throw Error('For gpt-transcribe supply languages, e.g. ["cs"], instead of language.');
    if(languages!==undefined&&(!Array.isArray(languages)||!languages.length||!languages.every(code)||
        language!==undefined||legacy||speakers||whisper))
        throw Error('Use languages with two-letter language codes on gpt-transcribe, or language on legacy models.');
    if(keywords!==undefined&&(legacy||whisper||speakers))throw Error('Use keywords with gpt-transcribe.');
    const format=q.response_format===undefined?'json':q.response_format;
    if(!['json','verbose_json','diarized_json'].includes(format))throw Error('Use a supported JSON transcript format.');
    if(format!=='json'&&(legacy||current||speakers&&format!=='diarized_json'||whisper&&format!=='verbose_json'))
        throw Error('For file transcription check response_format against the selected model. gpt-transcribe accepts json.');
    if(timing!==undefined&&(format!=='verbose_json'||!Array.isArray(timing)||!timing.length||
        !timing.every(k=>k==='word'||k==='segment')))throw Error('Word or segment timestamps require verbose_json.');
    if((current||legacy||whisper)&&(q.known_speaker_names!==undefined||q.known_speaker_references!==undefined))
        throw Error('Speaker references need a compatible diarization model.');
    if(q.include!==undefined&&(speakers||whisper||format!=='json'||!Array.isArray(q.include)||
        !q.include.every(k=>k==='logprobs')))throw Error('Log probabilities require a compatible model and json transcript.');
    const {known_speaker_names:names,known_speaker_references:refs}=q;
    if(names!==undefined||refs!==undefined){
        if(!Array.isArray(names)||!Array.isArray(refs)||names.length!==refs.length||names.length>4||
            !names.every(n=>typeof n==='string'&&n.trim())||!refs.every(r=>typeof r==='string'&&/^data:[^,]+,.+/i.test(r)))
            throw Error('Match up to four known speakers with one audio data URL per name.');
    }
    if(speakers&&q.prompt!==undefined)throw Error('Diarization does not accept a prompt.');
}

export function recordTranscript(receipt,data,q){
    const requestedFormat=q.response_format??'json';
    const possible=!receipt.transcriptTimingVerification&&!receipt.transcriptDurationUsageVerification?.reason;
    const annotation=(list,requested)=>requested&&possible&&list?.length?'reported':'unverified';
    const diarized=requestedFormat==='diarized_json';
    receipt.transcriptEvidence={
        requestedFormat,mediaType:receipt.uploadMediaType??null,
        languages:receipt.languageEvidence??(typeof data.language==='string'&&data.language.trim()?'reported':'unreported'),
        speakerLabels:annotation(data.segments,diarized),
        wordTimings:annotation(data.words,requestedFormat==='verbose_json'),
        segmentTimings:annotation(data.segments,diarized||requestedFormat==='verbose_json'),
        usageSeconds:data.usage?.type==='duration'&&Number.isFinite(data.usage.seconds)&&data.usage.seconds>=0?data.usage.seconds:null,
        semanticAccuracy:'unverified'
    };
}
