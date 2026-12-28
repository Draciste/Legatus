// Render a saved verbose or diarized transcript locally. Timing is supplied
// by the source. Never guess speaker identity or promote it to a transcript check.
const check=(value,message)=>{if(!value)throw Error(message);};
function text(s){
    check(typeof s==='string'&&s.isWellFormed()&&s.trim()&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|-->/u.test(s),
        'Expected plain caption text.');
    return s.trim().replace(/\s+/gu,' ');
}
function time(ms,sep){
    const digits=(x,n=2)=>String(Math.floor(x)).padStart(n,'0');
    return digits(ms/3600000)+':'+digits(ms/60000%60)+':'+digits(ms/1000%60)+sep+digits(ms%1000,3);
}

export function captions({format,transcript}){
    check(['srt','vtt'].includes(format),'Use srt or vtt.');
    const {duration,segments}=transcript??{};
    check(Number.isFinite(duration)&&duration>0&&duration<360000&&Array.isArray(segments)&&segments.length>0,
        'Expected duration in seconds and timed transcript segments.');
    const sep=format==='srt'?',':'.',speakers=segments.some(s=>s?.speaker!=null);
    const lines=[],words=[];
    let prior=0;
    for(const segment of segments){
        const {start,end,speaker}=segment??{};
        check(Number.isFinite(start)&&Number.isFinite(end)&&start>=prior&&end<=duration&&Math.round(start*1000)<Math.round(end*1000),
            'Cue outside duration, overlapping, reversed or shorter than display precision.');
        prior=end;
        const phrase=text(segment.text);
        words.push(phrase);
        const label=speakers?text(speaker)+': ':'';
        const content=(label+phrase).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
        lines.push([lines.length+1,time(Math.round(start*1000),sep)+' --> '+time(Math.round(end*1000),sep),content].join('\n'));
    }
    const source=text(transcript.text);
    let offset=0;
    for(const [index,phrase] of words.entries()){
        if(index && source[offset]===' ')offset++;
        else if(index){
            // A cue boundary cannot silently split a word or a number. Allow
            // punctuation and writing systems that commonly omit separators.
            const end=words[index-1].match(/.\p{M}*$/u)?.[0]??'';
            const start=phrase.match(/^./u)[0];
            const joined=c=>/[\p{L}\p{N}]/u.test(c)&&
                !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Khmer}\p{Script=Lao}\p{Script=Myanmar}]/u.test(c);
            check(!joined(end)||!joined(start),'Ambiguous segment boundary. Review the transcript.');
        }
        check(source.startsWith(phrase,offset),'Segment text differs from transcript.');
        offset+=phrase.length;
    }
    check(offset===source.length,'Segment text differs from transcript.');
    return {format,cues:lines.length,content:(format==='vtt'?'WEBVTT\n\n':'')+lines.join('\n\n')+'\n\n',
        timingSource:'transcript-segments',verbatimVerified:false,speakerIdentityVerified:false};
}
