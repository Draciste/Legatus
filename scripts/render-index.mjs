// The index documents this checkout. Rendering it does not probe any provider.
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {compactCatalog,discover} from './openai-workbench.mjs';

const path=new URL('../references/action-index.md',import.meta.url);
const groups=[
    ['Find and plan','discover work lanes retention cache estimate benchmark tokens cli inventory interfaces mcp codex chatkit provider','work.plan',
        'Start with the exact ID. A local plan describes supported combinations, costs and missing evidence. Rerun against the same snapshot if interrupted. An online check needs current source access.'],
    ['Funding and permissions','funding controls daybreak defense-factory workload costs','funding',
        'Keep the organization, project and observation time with each decision. Reread stale amounts. Missing coverage leaves the paid remainder unknown.'],
    ['Models and platform controls','models admin safety','models.list',
        'Inspect page order, continuation and access scope. Continue with the same project and cursor. An admin read can fail while a project call succeeds.'],
    ['Responses and decisions','responses decisions','responses.retrieve',
        'Keep the response ID, output items and ordered tool calls. Recover accepted work by ID before considering another submission. A model answer still needs an independent check.'],
    ['Batch and scheduled work','batch batches automations','automations.preview',
        'Save the schedule or Batch ID. Match each invocation or custom ID and any error file separately. Pausing a schedule does not cancel accepted work.'],
    ['Agents and sessions','agents sessions session workspace','sessions.turns.retrieve',
        'Use the same agent, project and turn or Workspace run. Collect events and join output to the producing step. A recovered session can still have an unfinished turn.'],
    ['Stores and credentials','environments prewarm vaults stores memorystores historystores skills','skills.review',
        'Inspect version, expiry and resource ownership. Refresh metadata after a lost reply. Do not retry a secret write merely because its value cannot be read back.'],
    ['Files and retrieval','files uploads vectorstores index containers embeddings conversations','files.retrieve',
        'Bind content to the selected file and parent. Match the size and digest after download. Resume uploads only from confirmed part IDs. Poll indexing separately.'],
    ['Media and classifiers','audio images live realtime webrtc calls moderations provenance','audio.verify',
        'Keep the selected formats, session identity and verified byte counts. Check decoded media and actual call state before retrying. A new connection can incur a new charge.'],
    ['Receipts and reviews','jobs remote result webhook webhooks agent review audit events recipes trials judges','result.list',
        'Keep the original attempt, reference and error. Resume against the same object and checkpoint directory. A receipt proves only the fields it actually contains.'],
    ['Installation','update','update.status',
        'Check the selected path and the running versions. Verify in a new process after an interrupted switch. Read the recovery notes before replacing an installation.']
];
const aliases={'openai-admin-api-key':'admin','openai-project-api-key':'project','workspace-access-token':'workspace',
    'webhook-secret-and-project':'webhook + project','connected-host':'plugin'};
const entries={'openai-agents.ps1':'API','openai-workbench.mjs':'workbench','openai-jobs.ps1':'jobs',
    'openai-delegate.ps1':'delegate','openai-live-video.mjs connectLiveVideo':'host WebRTC',
    'Node withRealtimeReceiver only':'private Node callback','Daybreak Defense Factory plugin':'Defense Factory'};
const cell=s=>String(s).replace(/\|/g,'\\|').replace(/\s+/g,' ').replace(/;\s*/g,'. ').trim();
const guide=r=>r.reference.replace(/^references\//,'');
const effect=r=>[r.usesNetwork?'network':'local',r.mutatesRemoteState?'change':'',r.startsRemoteWork?'work':'',
    r.futureWork?.maySchedule?'schedule':r.futureWork?'plan state':''].filter(Boolean).join(' + ');

export function renderIndex(rows=compactCatalog()) {
    const ids=new Set();
    const lines=['# Action index','',
        'Generated from the Legatus discovery catalog by `node scripts/render-index.mjs --write`. '+
        'Use the index from the version you run. The [workbench](workbench.md) explains how to pass inputs.','',
        'Each example below looks up one operation offline. Expect `matches[0].action` to equal the ID, '+
        'with `dispatch` and `authorized` both false. For required fields, limits and a possible example, read the full match. '+
        'The examples inspect definitions even for destructive operations.','',
        'API means `scripts/openai-agents.ps1` or the Node invocation interface. Workbench means `scripts/openai-workbench.mjs`. '+
        'Jobs and delegate use the corresponding PowerShell scripts. An MCP tool is available only if the connected server advertises it.','',
        'A project key and an admin key have different scopes. Workspace uses its own token. None means no Legatus API credential. '+
        'Local tools may still depend on their host configuration. Network includes optional reads. Change covers remote state. '+
        'Work can involve a model, a service or a new turn. Schedule can enable later billable runs. '+
        'Local files may change even during retrieval. Check [planning](planning.md) before acting.',''];
    for(const [title,topics,example,detail] of groups){
        const selected=rows.filter(r=>topics.split(' ').includes(r.action.split('.')[0]));
        const rep=selected.find(r=>r.action===example);
        const probe=discover(example,1);
        if(!rep||probe.matches[0]?.action!==example||probe.dispatch!==false||probe.authorized!==false)
            throw Error('Invalid offline example '+example);
        lines.push('## '+title,'','`node scripts/openai-workbench.mjs discover '+example+' 1`','',detail,'',
            '| ID and guide | Purpose | Entry point | Credential | Effect |','|---|---|---|---|---|');
        for(const row of selected) {
            if(ids.has(row.action))throw Error('Repeated action '+row.action);
            ids.add(row.action);
            const entry=entries[row.interface]??row.interface.replace(/^openai-agents.mjs /,'');
            lines.push('| [`'+row.action+'`]('+guide(row)+') | '+cell(row.summary)+' | '+
                cell(entry)+(row.mcp&&!entry.startsWith('MCP ')?' or MCP `'+row.mcp+'`':'')+
                ' | '+(aliases[row.credential]??row.credential)+' | '+effect(row)+' |');
        }
        lines.push('');
    }
    if(ids.size!==rows.length)throw Error('Missing group for '+rows.filter(r=>!ids.has(r.action)).map(r=>r.action).join(', '));
    return lines.join('\n');
}

export function checkIndex(actual=readFileSync(path,'utf8'),rows=compactCatalog()){
    if(actual.replace(/\r\n/g,'\n')!==renderIndex(rows))throw Error('Review and regenerate references/action-index.md.');
    return {actions:rows.length,groups:groups.length};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
    if(process.argv.length===3&&process.argv[2]==='--write')writeFileSync(path,renderIndex());
    else console.log(JSON.stringify(checkIndex()));
}
