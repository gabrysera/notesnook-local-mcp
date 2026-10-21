import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const fields=['id','title','tags','notebookIds'];
const keys=(o,allowed)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>allowed.includes(k));
function validChange(c){
 return keys(c,fields)&&typeof c.id==='string'&&c.id.length>0&&Object.keys(c).length>1&&
  (c.title===undefined||(typeof c.title==='string'&&c.title.trim().length>0&&c.title.length<=500&&!/[\r\n]/.test(c.title)))&&
  (c.tags===undefined||(Array.isArray(c.tags)&&c.tags.length<=50&&c.tags.every(t=>typeof t==='string'&&t.trim().length>0&&t.length<=100)))&&
  (c.notebookIds===undefined||(Array.isArray(c.notebookIds)&&c.notebookIds.length<=10&&c.notebookIds.every(t=>typeof t==='string'&&t.length>0)));
}
const hashId=id=>createHash('sha256').update(id).digest('hex');
const digest=ids=>createHash('sha256').update(JSON.stringify([...ids].sort())).digest('hex');
export const metadataPreviewSchema={type:'object',properties:{changes:{type:'array',minItems:1,maxItems:50,items:{type:'object',properties:{id:{type:'string',minLength:1},title:{type:'string',minLength:1,maxLength:500},tags:{type:'array',maxItems:50,items:{type:'string',minLength:1,maxLength:100}},notebookIds:{type:'array',maxItems:10,items:{type:'string',minLength:1}}},required:['id'],additionalProperties:false}}},required:['changes'],additionalProperties:false};
export function metadataPolicy(directory){
 async function record(id){
  if(!uuid.test(id??''))return null;
  try{const r=JSON.parse(await readFile(path.join(directory,id+'.json'),'utf8'));return r.policy==='authorized-metadata-v1'&&typeof r.targetDigest==='string'&&Array.isArray(r.targetHashes)&&r.targetHashes.every(h=>/^[a-f0-9]{64}$/.test(h))?r:null;}catch{return null;}
 }
 return {
  async permits(name,args){
   if(name==='notes_preview')return keys(args,['changes'])&&Array.isArray(args.changes)&&args.changes.length>=1&&args.changes.length<=50&&args.changes.every(validChange)&&new Set(args.changes.map(c=>c.id)).size===args.changes.length;
   if(name==='notes_apply')return keys(args,['planId','confirmed'])&&args.confirmed===true&&!!await record(args.planId);
   if(name==='notes_recovery_preview')return keys(args,['planId'])&&!!await record(args.planId);
   return false;
  },
  async remember(name,result,args){
   if(!['notes_preview','notes_recovery_preview'].includes(name)||result.isError)return;
   const r=result.structuredContent??JSON.parse(result.content.find(c=>c.type==='text')?.text??'null');
   if(!uuid.test(r?.planId??'')||!Array.isArray(r.changes)||r.changes.length<1||r.changes.length>50||(r.bodyRestorations?.length??0)>0)throw Error('METADATA_PLAN_SCOPE_MISMATCH');
   for(const c of r.changes){
    if(typeof c.id!=='string'||!keys(c.after,[...fields,'archived'])||c.after.id!==c.id||('archived' in c.after&&c.after.archived!==c.before?.archived))throw Error('METADATA_PLAN_SCOPE_MISMATCH');
   }
   const ids=r.changes.map(c=>c.id);if(new Set(ids).size!==ids.length)throw Error('METADATA_PLAN_SCOPE_MISMATCH');
   const targetDigest=digest(ids);
   if(name==='notes_preview'&&targetDigest!==digest(args.changes.map(c=>c.id)))throw Error('METADATA_PLAN_SCOPE_MISMATCH');
   if(name==='notes_recovery_preview'){const parent=await record(args.planId);if(!parent||!ids.every(id=>parent.targetHashes.includes(hashId(id))))throw Error('METADATA_PLAN_SCOPE_MISMATCH');}
   await mkdir(directory,{recursive:true,mode:0o700});
   await writeFile(path.join(directory,r.planId+'.json'),JSON.stringify({policy:'authorized-metadata-v1',targetDigest,targetHashes:ids.map(hashId),createdAt:Date.now()}),{flag:'wx',mode:0o600});
  }
 };
}
