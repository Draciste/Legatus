const wellFormed = text => typeof text === 'string' && text.isWellFormed();
const visibleText = text => wellFormed(text) && /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{M}\u2800]/u.test(text);
const dictionary = v => !!v && typeof v === 'object' && !Array.isArray(v);
const urlTarget = url => visibleText(url) && /^https?:\/\/[^/\\?#]/i.test(url) &&
    !/[\p{White_Space}\p{Cc}\\]|%(?![\da-f]{2})/iu.test(url) && URL.canParse(url);
function encodedData(value, allowBare=false) {
    if (!visibleText(value)) return false;
    const prefix = /^data:[\w.+-]+\/[\w.+-]+;base64,/i.exec(value);
    if (!prefix && !allowBare) return false;
    const raw = value.slice(prefix?.[0].length ?? 0);
    return /^[A-Za-z0-9+/]+={0,2}$/.test(raw) && (raw.endsWith('=') ? raw.length%4===0 : raw.length%4!==1);
}
const mediaUrl = v => urlTarget(v) || encodedData(v);
const videoShape = o => dictionary(o) && Number.isFinite(o.duration_seconds) && o.duration_seconds>=0 && typeof o.has_audio==='boolean' &&
    [o.width,o.height].every(n=>Number.isSafeInteger(n) && n>0) && (o.source_fps===undefined || Number.isFinite(o.source_fps) && o.source_fps>0);
export {wellFormed,visibleText,dictionary,urlTarget,encodedData,mediaUrl,videoShape};
