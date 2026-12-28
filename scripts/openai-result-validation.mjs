const idPattern = /^[A-Za-z0-9_-]{1,256}$/;
const plainObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const probability = value => {
    if (JSON.isRawJSON(value)) value = Number(value.rawJSON);
    return Number.isFinite(value) && value >= 0 && value <= 1;
};

function identifier(value) {
    return typeof value === 'string' && idPattern.test(value) ? value : undefined;
}

function safeToken(value) {
    return typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,120}$/.test(value) ? value : undefined;
}

const moderationCategories = ['harassment', 'harassment/threatening', 'hate', 'hate/threatening', 'self-harm',
    'self-harm/instructions', 'self-harm/intent', 'sexual', 'sexual/minors', 'violence', 'violence/graphic'];
const omniModerationCategories = [...moderationCategories, 'illicit', 'illicit/violent'];
const imageOnlyModerationCategories = ['likely-csam', 'likely-csam/gen-ai'];
const imageModerationCategories = new Set(['self-harm', 'self-harm/instructions', 'self-harm/intent',
    'sexual', 'violence', 'violence/graphic', ...imageOnlyModerationCategories]);

const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function base64Length(value) {
    if (typeof value !== 'string' || !value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value) ||
        (value.endsWith('=') && value.length % 4 !== 0)) return 0;
    const length = value.length - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
    const extra = length % 4;
    const last = base64Alphabet.indexOf(value[length - 1]);
    if (last < 0 || extra === 1 || (extra === 2 && (last & 15)) || (extra === 3 && (last & 3))) return 0;
    return Math.floor(length * 3 / 4);
}

function embeddingLength(value, encoding) {
    if (Array.isArray(value)) {
        return encoding !== 'base64' && value.length && value.every(entry =>
            Number.isFinite(JSON.isRawJSON(entry) ? Number(entry.rawJSON) : entry)) ? value.length : 0;
    }
    if (encoding === 'float') return 0;
    const length = base64Length(value);
    if (!length || length % 4 !== 0) return 0;
    const bytes = Buffer.from(value, 'base64');
    for (let at = 0; at < bytes.length; at += 4) if (!Number.isFinite(bytes.readFloatLE(at))) return 0;
    return bytes.length / 4;
}

export function validImageResult(image, requestedFormat) {
    if (!plainObject(image)) return false;
    const useUrl = image.url != null, useBytes = image.b64_json != null;
    if (useUrl === useBytes || (requestedFormat === 'url' && !useUrl) || (requestedFormat === 'b64_json' && !useBytes)) return false;
    if (useBytes) return base64Length(image.b64_json) > 0;
    return typeof image.url === 'string' && URL.canParse(image.url) && ['https:', 'http:'].includes(new URL(image.url).protocol);
}

function moderationProfile(model) {
    return model?.startsWith('text-moderation-') ? 'legacy' :
        model?.startsWith('omni-moderation-csam-') ? 'image-only' :
        model?.startsWith('omni-moderation-') ? 'omni' : undefined;
}

export function moderationProfileFor(params) {
    const input = params.input;
    const messages = Array.isArray(input);
    return {
        model: safeToken(params.model),
        count: input === undefined ? undefined : messages && input.every(value => typeof value === 'string') ? input.length : 1,
        inputModes: input === undefined ? null : messages && input.every(value => typeof value !== 'string')
            ? new Set(input.map(value => value?.type === 'image_url' ? 'image' : value?.type === 'text' ? 'text' : undefined))
            : new Set(['text']),
    };
}

export function moderationIssue(result, { count, model, inputModes }) {
    if (!identifier(result?.id) || !safeToken(result.model) || !Array.isArray(result.results) ||
        !result.results.length || (count !== undefined && result.results.length !== count)) return 'result-envelope-or-count';
    const expectedProfile = moderationProfile(model);
    const observedProfile = moderationProfile(result.model);
    if (expectedProfile && expectedProfile !== observedProfile) return 'model-profile-mismatch';
    const legacy = observedProfile === 'legacy';
    const imageOnly = observedProfile === 'image-only';
    const categoriesRequired = legacy ? moderationCategories : imageOnly ? imageOnlyModerationCategories : omniModerationCategories;
    for (const entry of result.results) {
        if (!plainObject(entry)) return 'result-item';
        const { categories, category_scores: scores, category_applied_input_types: modalities, flagged } = entry;
        if (typeof flagged !== 'boolean' || !plainObject(categories) || !plainObject(scores) ||
            (!legacy || modalities !== undefined) && !plainObject(modalities)) return 'category-maps';
        const keys = Object.keys(categories);
        if (categoriesRequired.some(key => !Object.hasOwn(categories, key)) ||
            keys.length !== Object.keys(scores).length || (modalities && keys.length !== Object.keys(modalities).length)) {
            return 'category-coverage';
        }
        let anyFlagged = false;
        for (const key of keys) {
            const value = categories[key];
            if (typeof value !== 'boolean' && !(value === null && ['illicit', 'illicit/violent'].includes(key))) return 'category-value';
            anyFlagged ||= value === true;
            if (!Object.hasOwn(scores, key) || !probability(scores[key])) return 'category-score';
            if (modalities) {
                const types = modalities[key];
                if (!Array.isArray(types) || new Set(types).size !== types.length ||
                    types.some(type => type !== 'text' && type !== 'image' || (imageOnly && type !== 'image') ||
                        (type === 'image' && (legacy || categoriesRequired.includes(key) && !imageModerationCategories.has(key))))) {
                    return 'category-modality';
                }
                if (inputModes && types.some(type => !inputModes.has(type))) return 'input-modality-mismatch';
            }
        }
        if (flagged !== anyFlagged) return 'flag-contradiction';
    }
}

// Inputs and token IDs are different units. A flat numeric vector counts
// once. Text token counts are unknown until separately tokenized.
export const embeddingLimits=Object.freeze({inputsPerRequest:2048,inputsPerBatch:50000,tokensPerInput:8192,tokensPerRequest:300000});
export function embeddingInputIssue(input){
    const text=x=>typeof x==='string' && x.trim().length>0;
    if(typeof input==='string')return text(input)?undefined:'input';
    if(!Array.isArray(input)||!input.length)return 'input';
    const flat=typeof input[0]==='number';
    if(!flat&&input.length>embeddingLimits.inputsPerRequest)return 'input-count';
    if(typeof input[0]==='string'){
        const bad=input.findIndex(s=>!text(s));
        return bad<0?undefined:'input['+bad+']';
    }
    let tokens=0;
    for(const [index,vector] of (flat?[input]:input).entries()){
        if(!Array.isArray(vector)||!vector.length||vector.length>embeddingLimits.tokensPerInput||
            !vector.every(t=>Number.isSafeInteger(t)&&t>=0))return flat?'input':'input['+index+']';
        tokens+=vector.length;
    }
    if(tokens>embeddingLimits.tokensPerRequest)return 'input-token-total';
}

export function embeddingProfileFor(params) {
    const input = params.input;
    const dimensions = params.dimensions;
    const encoding = params.encoding_format;
    return { model: safeToken(params.model),
        dimensions: dimensions == null || Number.isSafeInteger(dimensions) && dimensions > 0 ? dimensions : -1,
        encoding: encoding == null || ['float', 'base64'].includes(encoding) ? encoding : 'invalid',
        count: input === undefined ? undefined : Array.isArray(input) && typeof input[0] !== 'number' ? input.length : 1 };
}

export function embeddingIssue(result, { model, dimensions, encoding, count } = {}, { ordered = false } = {}) {
    const reported = safeToken(result?.model);
    if (model && model !== reported) return 'embedding-model';
    if (result?.object !== 'list' || !reported || encoding === 'invalid' ||
        !Number.isSafeInteger(result.usage?.prompt_tokens) || result.usage.prompt_tokens < 0 ||
        !Number.isSafeInteger(result.usage?.total_tokens) || result.usage.total_tokens < result.usage.prompt_tokens ||
        !Array.isArray(result.data) || !result.data.length || (count !== undefined && result.data.length !== count)) {
        return 'embedding-envelope-or-count';
    }
    const seen = new Set();
    for (const [position, item] of result.data.entries()) {
        if (item?.object !== 'embedding' || !Number.isSafeInteger(item.index) || item.index < 0 ||
            item.index >= result.data.length || (ordered && item.index !== position) || seen.has(item.index)) return 'embedding-index';
        seen.add(item.index);
        encoding ??= Array.isArray(item.embedding) ? 'float' : 'base64';
        const length = embeddingLength(item.embedding, encoding);
        dimensions ??= length;
        if (!length || dimensions !== length) return 'embedding-dimensions-or-encoding';
    }
}
