import {toolDefinition} from '../src/tool-catalog.mjs';
// Keep enforcement in the upstream validator. Avoid Unicode property escapes in
// the advertised JSON Schema: consumers do not all compile patterns as JS /u.
export function portableSchema(value){
 if(Array.isArray(value))return value.map(portableSchema);
 if(!value||typeof value!=='object')return value;
 return Object.fromEntries(Object.entries(value).filter(([key,v])=>!(key==='pattern'&&typeof v==='string'&&/\\[pP]\{/.test(v))).map(([key,v])=>[key,portableSchema(v)]));
}
export function portableTool(tool){
 const definition=toolDefinition(tool.name);
 const description=definition.fullDescription??definition.description;
 return {...tool,description,inputSchema:portableSchema(tool.inputSchema)};
}
