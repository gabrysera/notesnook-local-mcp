import {NoteReader} from './note-reader.js';
import {NoteEditing} from './note-editing.js';
import {SyncService} from './sync-service.js';
import {AuthorizationService} from './authorization-service.js';
import type {CoreSession} from './core-contract.js';
import {RecordMaintenance} from './record-maintenance.js';
import {OperationEngine} from './operation-engine.js';
import {NoteCreation} from './note-create.js';
import {NotebookTrash} from './notebook-trash.js';
import {NotebookOperations} from './notebook-operations.js';
import {createHash} from 'node:crypto';
function stable(v: any): any {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().filter(k => !['synced', 'remote', 'migrated'].includes(k)).map(k => [k, stable(v[k])]));
  return v;
}
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(stable(v))).digest('hex');
export class Bridge {
  private tail: Promise<any> = Promise.resolve();
  constructor(public core: CoreSession, public offline = false) {}
  run<T>(f: () => Promise<T>): Promise<T> {
    const next = this.tail.then(f, f); this.tail = next.catch(() => {}); return next;
  }
  private readonly synchronizer=new SyncService(()=>this.core,()=>this.offline);
  private readonly authorization=new AuthorizationService(()=>this.core);
  sync(){return this.synchronizer.sync();}
  async notebooksPreview(changes: any[]):Promise<any> { if(changes.some(c=>c.action==='trash')){if(changes.length!==1)throw new Error('Preview notebook deletion separately');return new NotebookTrash(this).preview(changes[0].id);}return new NotebookOperations(this).preview(changes); }
  async notebooksApply(id: string, confirmed: boolean):Promise<any> { if(await this.core.storage.read('notebook-trash:'+id))return new NotebookTrash(this).apply(id,confirmed);return new NotebookOperations(this).apply(id,confirmed); }
  async notebooksRecoveryPreview(id: string):Promise<any> { if(await this.core.storage.read('notebook-trash:'+id))return new NotebookTrash(this).recoveryPreview(id);return new NotebookOperations(this).recoveryPreview(id); }
  config(){return this.authorization.config();}
  async storageStatus(){return new RecordMaintenance(this.core).status();}
  async storageCleanupPreview(days:number,limit:number){return new RecordMaintenance(this.core).preview(days,limit);}
  async storageCleanupApply(id:string,confirmed:boolean){return new RecordMaintenance(this.core).apply(id,confirmed);}
  async operationStatus(id:string){return new OperationEngine(this.core).inspect(id);}
  async createPreview(input:any){return new NoteCreation(this).preview(input);}
  async createApply(id:string,confirmed:boolean){if(await this.core.storage.read('create-undo:'+id))return new NoteCreation(this).recoveryApply(id,confirmed);return new NoteCreation(this).apply(id,confirmed);}
  async createRecoveryPreview(id:string){return new NoteCreation(this).recoveryPreview(id);}
  private readonly reader=new NoteReader(this,hash);
  image(id:string,attachmentId:string):ReturnType<NoteReader['image']>{return this.reader.image(id,attachmentId);}
  books(id:string):ReturnType<NoteReader['books']>{return this.reader.books(id);}
  notebooks():ReturnType<NoteReader['notebooks']>{return this.reader.notebooks();}
  snapshot(id:string):ReturnType<NoteReader['snapshot']>{return this.reader.snapshot(id);}
  search(query='',limit=30):ReturnType<NoteReader['search']>{return this.reader.search(query,limit);}
  searchPage(query='',limit=30,offset=0,expectedRevision?:string):ReturnType<NoteReader['searchPage']>{return this.reader.searchPage(query,limit,offset,expectedRevision);}
  read(id:string,includeBlocks=false):ReturnType<NoteReader['read']>{return this.reader.read(id,includeBlocks);}
  blocks(id:string,offset=0,limit=100,expectedFingerprint?:string):ReturnType<NoteReader['blocks']>{return this.reader.blocks(id,offset,limit,expectedFingerprint);}
  private readonly editing=new NoteEditing(this);
  preview(changes:unknown[]){return this.editing.preview(changes);}
  apply(planId:string,confirmed:boolean){return this.editing.apply(planId,confirmed);}
  recoveryPreview(planId:string){return this.editing.recoveryPreview(planId);}
}
