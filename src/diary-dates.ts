import {randomUUID} from 'node:crypto';
import type {Bridge} from './bridge.js';
import {newOperationPlan} from './operation-contract.js';

type Day={year:number;month:number;day:number};
type Change={id:string;title:string;before:number;after:number;modified:number;afterModified?:number};
type Plan={id:string;createdAt:number;status:'preview'|'consumed';notebookId:string;timeZone:string;changes:Change[];recoveryOf?:string};
const key=(id:string)=>'diary-dates:'+id;
const ttl=30*60*1000;
const pad=(n:number)=>String(n).padStart(2,'0');
const iso=(d:Day)=>`${d.year}-${pad(d.month)}-${pad(d.day)}`;
function utc(d:Day,hour=0){return Date.UTC(d.year,d.month-1,d.day,hour);}
const months=[
 'gennaio gen january jan','febbraio feb february','marzo mar march','aprile apr april','maggio mag may','giugno giu june jun',
 'luglio lug july jul','agosto ago august aug','settembre set sett september sep sept','ottobre ott october oct','novembre nov november','dicembre dic december dec'
];
function monthNumber(name:string){return months.findIndex(m=>m.split(' ').includes(name))+1;}
export function parseDiaryTitle(title:string):Day|undefined{
 const t=title.trim().normalize('NFC').toLowerCase().replace(/\s+/gu,' ');
 const a=/^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
 const b=/^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/.exec(t);
 const c=/^(\d{1,2})(?:°|º)? ([a-z]+)\.? (\d{4})$/.exec(t);
 const e=/^([a-z]+)\.? (\d{1,2}),? (\d{4})$/.exec(t);
 let d:Day;
 if(a)d={year:Number(a[1]),month:Number(a[2]),day:Number(a[3])};
 else if(b)d={year:Number(b[4]),month:Number(b[3]),day:Number(b[1])};
 else if(c)d={year:Number(c[3]),month:monthNumber(c[2]),day:Number(c[1])};
 else if(e)d={year:Number(e[3]),month:monthNumber(e[1]),day:Number(e[2])};
 else return;
 if(d.year<1900||d.year>9999||d.month<1||d.month>12||d.day<1||d.day>31)return;
 const check=new Date(utc(d));
 if(check.getUTCFullYear()!==d.year||check.getUTCMonth()+1!==d.month||check.getUTCDate()!==d.day)return;
 return d;
}
function formatter(timeZone:string){
 return new Intl.DateTimeFormat('en-GB',{timeZone,calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
}
function parts(f:Intl.DateTimeFormat,ms:number){
 const p=Object.fromEntries(f.formatToParts(ms).map(x=>[x.type,x.value]));
 return {year:Number(p.year),month:Number(p.month),day:Number(p.day),hour:Number(p.hour),minute:Number(p.minute),second:Number(p.second)};
}
export function diaryDateChange(title:string,before:number,timeZone:string):number|undefined{
 const day=parseDiaryTitle(title);if(!day||!Number.isSafeInteger(before)||!Number.isFinite(new Date(before).valueOf()))return;
 const f=formatter(timeZone);
 if(iso(parts(f,before))===iso(day))return;
 // Choose local noon, avoiding most DST transitions and date changes at midnight.
 const target=utc(day,12);let result=target;
 for(let i=0;i<4;i++){const p=parts(f,result);const observed=utc(p,p.hour)+p.minute*60000+p.second*1000;const delta=target-observed;if(!delta)break;result+=delta;}
 const actual=parts(f,result);
 if(iso(actual)!==iso(day)||actual.hour!==12||actual.minute!==0||actual.second!==0)return;
 return result;
}
function eligible(n:any){return n&&n.type==='note'&&!n.deleted&&!n.dateDeleted&&!n.locked&&!n.localOnly&&!n.readonly&&!n.conflicted&&Number.isSafeInteger(n.dateCreated)&&Number.isFinite(new Date(n.dateCreated).valueOf())&&Number.isSafeInteger(n.dateModified);}
export class DiaryDates{
 constructor(private readonly bridge:Bridge){}
 private async notebook(expected?:string){
  const config=await this.bridge.config();
  const matches=(await this.bridge.core.db.notebooks.all.fields(['id','title']).items()).filter(n=>config.notebookIds.includes(n.id)&&n.title==='Diario');
  if(matches.length!==1||(expected&&matches[0].id!==expected))throw Error('Exactly one locally authorized notebook named Diario is required.');
  return matches[0].id;
 }
 private async rows(notebookId:string){
  const db=this.bridge.core.db;
  return db.relations.from({id:notebookId,type:'notebook'},'note').selector.fields(['id','type','title','dateCreated','dateModified','deleted','dateDeleted','contentId','localOnly','readonly','conflicted']).items();
 }
 private async safeContentMetadata(n:{contentId?:string}){
  if(!n.contentId)return true;
  const row=await this.bridge.core.db.sql().selectFrom('content').select(['locked','localOnly','conflicted','deleted']).where('id','=',n.contentId).executeTakeFirst();
  return !!row&&!row.locked&&!row.localOnly&&!row.conflicted&&!row.deleted;
 }
 private async exclusivelyIn(id:string,notebookId:string){
  const books=await this.bridge.core.db.relations.to({id,type:'note'},'notebook').get();
  return books.length===1&&books[0].fromId===notebookId;
 }
 private async persist(p:Plan){await this.bridge.core.records.write(key(p.id),newOperationPlan('diary-dates',p));}
 private async load(id:string):Promise<Plan>{
  const p=await this.bridge.core.records.read(key(id));
  if(!p||p.id!==id)throw Error('Diary date plan unavailable.');
  return p;
 }
 async preview(timeZone:string){
  formatter(timeZone);await this.bridge.sync();
  const notebookId=await this.notebook();
  const rows=await this.rows(notebookId),changes:Change[]=[];
  const skipped={invalidTitle:0,ineligible:0,shared:0,alreadyCorrect:0,unrepresentableDate:0};
  for(const n of rows){
   if(!eligible(n)||!await this.safeContentMetadata(n)){skipped.ineligible++;continue;}
   const day=parseDiaryTitle(n.title);if(!day){skipped.invalidTitle++;continue;}
   if(!await this.exclusivelyIn(n.id,notebookId)){skipped.shared++;continue;}
   if(iso(parts(formatter(timeZone),n.dateCreated))===iso(day)){skipped.alreadyCorrect++;continue;}
   const after=diaryDateChange(n.title,n.dateCreated,timeZone);
   if(after===undefined){skipped.unrepresentableDate++;continue;}
   changes.push({id:n.id,title:n.title,before:n.dateCreated,after,modified:n.dateModified});
  }
  changes.sort((a,b)=>a.id.localeCompare(b.id));
  if(!changes.length)return {planId:null,timeZone,total:rows.length,changes,skipped};
  const p:Plan={id:randomUUID(),createdAt:Date.now(),status:'preview',notebookId,timeZone,changes};
  await this.persist(p);
  return {planId:p.id,timeZone,total:rows.length,changes,skipped};
 }
 private async recheck(p:Plan){
  await this.notebook(p.notebookId);
  const rows=new Map((await this.rows(p.notebookId)).map(n=>[n.id,n]));
  for(const c of p.changes){
   const n=rows.get(c.id);
   if(!eligible(n)||n.title!==c.title||n.dateCreated!==c.before||n.dateModified!==c.modified||!await this.safeContentMetadata(n)||!await this.exclusivelyIn(c.id,p.notebookId))throw Error('Diary metadata changed. Create a fresh preview; no writes were applied.');
  }
 }
 async apply(id:string,confirmed:boolean){
  if(confirmed!==true)throw Error('Explicit human approval required.');
  await this.bridge.sync();
  const p=await this.load(id);
  if(p.status!=='preview'||Date.now()-p.createdAt>ttl)throw Error('Plan expired or already used.');
  await this.bridge.core.atomic(async()=>{
   await this.recheck(p);
   const db=this.bridge.core.db;
   for(const c of p.changes){
    // Pinned official core's collection update marks the note unsynced and
    // updates dateModified. It touches no title, generated-title flag or body.
    await db.notes.collection.update([c.id],{dateCreated:c.after});
   }
   const rows=new Map((await this.rows(p.notebookId)).map(n=>[n.id,n]));
   for(const c of p.changes){
    const n=rows.get(c.id);
    if(!eligible(n)||n.title!==c.title||n.dateCreated!==c.after)throw Error('Date write verification failed; transaction rolled back.');
    c.afterModified=n.dateModified;
   }
   p.status='consumed';await this.persist(p);
  });
  let syncCompleted=false;
  try{await this.bridge.sync();syncCompleted=!this.bridge.offline;}catch{/* Local commit and recovery remain recorded. */}
  return {planId:id,updated:p.changes.length,savedLocally:true,syncCompleted};
 }
 async recoveryPreview(id:string){
  await this.bridge.sync();
  const prior=await this.load(id);
  if(prior.status!=='consumed'||prior.changes.some(c=>!Number.isSafeInteger(c.afterModified)))throw Error('No completed diary date operation to recover.');
  const p:Plan={id:randomUUID(),createdAt:Date.now(),status:'preview',notebookId:prior.notebookId,timeZone:prior.timeZone,recoveryOf:id,changes:prior.changes.map(c=>({id:c.id,title:c.title,before:c.after,after:c.before,modified:c.afterModified!}))};
  await this.recheck(p);await this.persist(p);
  return {planId:p.id,timeZone:p.timeZone,changes:p.changes};
 }
}
