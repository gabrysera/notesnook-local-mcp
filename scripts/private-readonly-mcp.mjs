// Compatibility entry for existing tests/profiles; new callers select one mode.
import {createPrivateConnection} from './private-connection.mjs';
export {readonlyTools,fullTools} from '../src/tool-catalog.mjs';
export async function createPrivateReadonlyMcp(upstream,options={}){
 const {testWrites=false,metadataWrites=false,fullAccess=false,...rest}=options;
 if([testWrites,metadataWrites,fullAccess].filter(Boolean).length>1||rest.mode!==undefined)throw new Error('AMBIGUOUS_CONNECTION_MODE');
 return createPrivateConnection(upstream,{...rest,mode:fullAccess?'full':metadataWrites?'metadata':testWrites?'test-title':'read-only'});
}
