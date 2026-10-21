import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
export const testNoteId='000000000000000000000001';
export {testWriteTools} from '../src/tool-catalog.mjs';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function testWritePolicy(directory){
 async function owned(id){
  if(!uuid.test(id??''))return false;
  try{const r=JSON.parse(await readFile(path.join(directory,id+'.json'),'utf8'));return r.testNoteId===testNoteId&&r.policy==='test-note-title-only-v1';}catch{return false;}
 }
 return {
  async permits(name,args){
   if(name==='notes_preview')return args&&Object.keys(args).every(k=>k==='changes')&&Array.isArray(args.changes)&&args.changes.length===1&&args.changes[0]?.id===testNoteId&&Object.keys(args.changes[0]).every(k=>['id','title'].includes(k))&&typeof args.changes[0].title==='string'&&args.changes[0].title.trim().length>0&&args.changes[0].title.length<=500&&!/[\r\n]/.test(args.changes[0].title);
   if(name==='notes_apply')return args?.confirmed===true&&Object.keys(args).every(k=>['planId','confirmed'].includes(k))&&await owned(args.planId);
   if(name==='notes_recovery_preview')return args&&Object.keys(args).every(k=>k==='planId')&&await owned(args.planId);
   return false;
  },
  async remember(name,result){
   if(!['notes_preview','notes_recovery_preview'].includes(name)||result.isError)return;
   const r=result.structuredContent??JSON.parse(result.content.find(c=>c.type==='text')?.text??'null');
   if(!uuid.test(r?.planId??'')||!Array.isArray(r.changes)||r.changes.length!==1||r.changes[0].id!==testNoteId||(r.bodyRestorations?.length??0)>0)throw Error('TEST_PLAN_SCOPE_MISMATCH');
   await mkdir(directory,{recursive:true,mode:0o700});
   await writeFile(path.join(directory,r.planId+'.json'),JSON.stringify({policy:'test-note-title-only-v1',testNoteId,createdAt:Date.now()}),{mode:0o600,flag:'wx'});
  }
 };
}
