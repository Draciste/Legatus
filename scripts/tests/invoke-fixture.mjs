import {buildClient,runInvocation} from '../openai-agents.mjs';

export async function run(action,request,options,reply) {
    const calls=[],records=[];
    const client=await buildClient('test',new URL('../agents-sdk/',import.meta.url),async(url,opt)=>{
        calls.push(new URL(url).pathname);
        const value=typeof reply==='function'? await reply(calls.length-1,url,opt):reply;
        return value instanceof Response ? value : Response.json(value);
    },'admin-test');
    const before=process.exitCode;
    try{
        process.exitCode=0;
        await runInvocation(client,{action,request,timeoutSeconds:10,...options},x=>records.push(structuredClone(x)));
        return {...records.at(-1),calls,records,exit:process.exitCode};
    }finally{process.exitCode=before;}
}
