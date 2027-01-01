// Resolve one shared per-user store for the runtime, setup and update workers.
// The explicit override fails closed. Invalid XDG base directories are ignored.
import path from 'node:path';
import { homedir } from 'node:os';

export function portableHome(env=process.env, platform=process.platform, home) {
    const local=(...parts)=>path.join(home??homedir(),...parts);
    let folder=env.DRACISTE_MEDIA_HOME;
    if(folder===undefined){
        const base=platform==='win32'?env.LOCALAPPDATA || local('AppData','Local'):
            platform==='darwin'?local('Library','Application Support'):
            path.isAbsolute(env.XDG_DATA_HOME||'')?env.XDG_DATA_HOME:local('.local','share');
        folder=path.join(base,'Draciste','media');
    }
    if(typeof folder!=='string'||!path.isAbsolute(folder) || /[\u0000-\u001f]/.test(folder) ||
       (platform==='win32' && !/^[a-z]:[\\/][^:*?<>|"]+$/i.test(folder)) ||
       path.resolve(folder)===path.parse(folder).root)
        throw Object.assign(Error('Use a private, absolute local media directory.'),{code:'MEDIA_PACK_PATH'});
    return path.resolve(folder);
}

// The detached worker and every subsequent setup/verification process
// must see the same media selection. Never forward a prefix or the full env.
export function mediaEnvironment(source=process.env) {
    const keys=['DRACISTE_MEDIA_HOME','DRACISTE_MEDIA_SEED','XDG_DATA_HOME'];
    return Object.fromEntries(Object.entries(source).filter(([key])=>
        keys.includes(process.platform==='win32'?key.toUpperCase():key)));
}
