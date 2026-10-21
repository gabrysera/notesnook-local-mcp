import {randomUUID} from 'node:crypto';
import {recordReadDiagnostic} from './private-connection-diagnostics.mjs';
// JSON compatibility is independent of access policy and never widens scope.
export async function noteReadResponse(result){
    const requestId=randomUUID();
    let snapshot;
    try{
     const candidate=result.structuredContent??JSON.parse(result.content.find(c=>c.type==='text')?.text??'null');
     if(!candidate||typeof candidate!=='object'||!candidate.note||typeof candidate.note!=='object'||typeof candidate.content?.data!=='string'||typeof candidate.fingerprint!=='string')throw Error('invalid snapshot');
     snapshot={...candidate,bridgeRequestId:requestId};
    }catch{
     await recordReadDiagnostic({time:new Date().toISOString(),requestId,tool:'notes_read',stage:'UPSTREAM_SNAPSHOT',code:'READ_SNAPSHOT_INVALID'});
     return {isError:true,content:[{type:'text',text:'READ_SNAPSHOT_INVALID; requestId:'+requestId+'; stage:UPSTREAM_SNAPSHOT'}]};
    }
    const text=JSON.stringify(snapshot);
    await recordReadDiagnostic({time:new Date().toISOString(),requestId,tool:'notes_read',stage:'READ_RESPONSE_SERIALIZED',code:'OK',responseCharacters:text.length,hasBody:true,hasBlocks:!!snapshot.blockInventory});
    return {structuredContent:snapshot,content:[{type:'text',text}]};
}
