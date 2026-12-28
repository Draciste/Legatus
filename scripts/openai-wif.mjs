// Optional OIDC claim pins are checked again on every token rotation. This is
// a routing guard. Only the issuer and identity service can verify trust.
const text=x=>typeof x==='string'&&x.length>0&&x.length<=4096&&x.trim()===x&&!/[\p{Cc}]/u.test(x)&&x.isWellFormed();
export function claimPins({LEGATUS_WIF_ISSUER:issuer,LEGATUS_WIF_AUDIENCE:audience,LEGATUS_WIF_SUBJECT:subject}){
    if(issuer==null&&audience==null&&subject==null)return;
    if(text(issuer)&&text(audience)&&(subject===undefined||text(subject))){
        let u;
        try{u=new URL(issuer);}catch{}
        if(u?.protocol==='https:'&&!u.username&&!u.password&&!/[?#\\]/.test(issuer))
            return {issuer,audience,subject};
    }
    throw Error('Pin a valid HTTPS workload issuer and audience together. No key fallback.');
}
export function checkClaims(claims,pins,now=Date.now()/1000){
    const {iss,aud,iat,exp,nbf,sub}=claims??{};
    const time=n=>Number.isSafeInteger(n)&&n>=0;
    if(!time(exp)||exp<=now+5||nbf!==undefined&&(!time(nbf)||nbf>now)||iat!==undefined&&(!time(iat)||iat>now))
        throw Error('Workload identity expired or not active. No key fallback.');
    if(!pins)return;
    const values=Array.isArray(aud)?aud:[aud];
    if(iss!==pins.issuer||!values.every(text)||!values.includes(pins.audience)||
        new Set(values).size!==values.length||pins.subject!==undefined&&sub!==pins.subject)
        throw Error('Workload issuer, audience or subject mismatch. No key fallback.');
}
