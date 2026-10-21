import {AuthorizationService} from './authorization-service.js';
// Read/authorization orchestration. Explicit edits and execution plans stay in Bridge.
import type {NoteReadContext} from './service-context.js';
import {atStage} from './diagnostics.js';
import {contentImageHashes} from './image-reference.js';
import {MAX_IMAGE_BYTES} from './image-storage.js';
import {notebookTree} from './notebook-tree.js';
import {inspectBlocks} from './richtext.js';
import {editorError} from './editor-error.js';
export class NoteReader{
 constructor(private readonly bridge:NoteReadContext,private readonly hash:(value:unknown)=>string){}
  async image(id:string,attachmentId:string){
    await this.bridge.sync();const state=await this.bridge.snapshot(id);
    const ref=await atStage<any>('CHECK_IMAGE_REFERENCE',async()=>{
     const linked=state.attachmentRefs.find((a:any)=>a.id===attachmentId||a.hash===attachmentId);
     if(linked)return linked;
     if(contentImageHashes(state.content).includes(attachmentId))return {hash:attachmentId};
     throw new Error('Image not linked to authorized note');
    });
    const a=await atStage<any>('READ_IMAGE_METADATA',async()=>{
     const item=await this.bridge.core.db.attachments.attachment(ref.id||ref.hash);
     if(!item)throw new Error('Image metadata unavailable for referenced hash');
     if(item.hash!==ref.hash)editorError('IMAGE_METADATA_INVALID','Image metadata does not match authorized reference');
     if(!['image/png','image/jpeg','image/gif','image/webp'].includes(item.mimeType)||!Number.isSafeInteger(item.size)||item.size<=0||item.size>MAX_IMAGE_BYTES||!Number.isSafeInteger(item.chunkSize)||item.chunkSize<=0||item.chunkSize>MAX_IMAGE_BYTES)throw new Error('Unsupported image or exceeds 8 MiB limit');
     return item;
    });
    await atStage('DOWNLOAD_IMAGE',()=>this.bridge.core.db.fs().downloadFile('mcp-image',a.hash,a.chunkSize));
    const bytes=await atStage('DECRYPT_IMAGE',async()=>{
     const raw:any=await this.bridge.core.db.attachments.read(a.hash,'uint8array');
     if(!raw)throw new Error('Image unavailable');
     if(!(raw instanceof Uint8Array)||raw.byteLength!==a.size||raw.byteLength>MAX_IMAGE_BYTES)throw new Error('Image size mismatch');
     const bytes=Buffer.from(raw);
     const valid=a.mimeType==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):a.mimeType==='image/jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:a.mimeType==='image/gif'?/^GIF8[79]a$/.test(bytes.subarray(0,6).toString()):bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';
     if(!valid)throw new Error('Image signature does not match MIME type');return bytes;
    });
    return {mcpImage:true,mimeType:a.mimeType,data:bytes.toString('base64')};
  }
  async books(id: string) { return this.bridge.core.db.relations.to({ id, type: 'note' }, 'notebook').selector.items(); }
  async notebooks() {
    await this.bridge.sync();
    const config = await this.bridge.config();
    const notebooks: any[] = await notebookTree(this.bridge.core, config.notebookIds);
    if (config.allowUnfiled === true) notebooks.unshift({ id: null, title: 'Unfiled (not in any notebook)', unfiled: true, notebookIds: [] });
    return notebooks;
  }
  async snapshot(id: string) {
    const config = await this.bridge.config();
    const db = this.bridge.core.db;
    const note = await atStage<any>('READ_NOTE',()=>db.notes.note(id));
    if (!note || note.locked || note.localOnly || note.deleted || note.dateDeleted) throw new Error('Note unavailable, locked or local-only');
    const books = await this.bridge.books(id);
    AuthorizationService.assertNoteScope(config,books);
    const content = note.contentId ? await atStage<any>('READ_CONTENT',()=>db.content.get(note.contentId)) : undefined;
    if (note.contentId && !content) throw new Error('Content not yet available');
    if (content && (content.locked || content.localOnly || typeof content.data !== 'string' || content.conflicted)) throw new Error('Content unavailable, locked, local-only or conflicted');
    const tags = await db.notes.tags(id);
    const state = { note, content, books: books.map((n: any) => ({ id: n.id, title: n.title })).sort((a: any,b: any) => a.id.localeCompare(b.id)), tags: tags.map((n: any) => ({ id: n.id, title: n.title })).sort((a: any,b: any) => a.id.localeCompare(b.id)) };
    const attachmentRefs = (await db.relations.from({ id, type: 'note' }, 'attachment').selector.items()).map((a: any) => ({ id: a.id, hash: a.hash })).sort((a: any, b: any) => a.id.localeCompare(b.id));
    const internalLinkIds = (await db.relations.from({ id, type: 'note' }, 'note').get()).map((r: any) => r.toId).sort();
    return { ...state, attachmentRefs, internalLinkIds, fingerprint: this.hash({ ...state, attachmentRefs, internalLinkIds }) };
  }
  async search(query = '', limit = 30) {
    await this.bridge.sync();
    const config = await this.bridge.config();
    const found = new Map<string, any>();
    const consider = async (n: any) => {
      if (n.locked || n.localOnly || n.deleted || n.dateDeleted || found.has(n.id)) return;
      try {
        const snapshot = await this.bridge.snapshot(n.id);
        if (!query || `${n.title}\n${snapshot.content?.data || ''}`.toLowerCase().includes(query.toLowerCase())) found.set(n.id, { id: n.id, title: n.title, archived: !!n.archived });
      } catch { /* Skip ineligible notes without revealing their content. */ }
    };
    for (const id of config.notebookIds) {
      const notes = await this.bridge.core.db.relations.from({ id, type: 'notebook' }, 'note').selector.items();
      for (const n of notes) {
        await consider(n);
        if (found.size >= limit) break;
      }
      if (found.size >= limit) break;
    }
    if (config.allowUnfiled === true && found.size < limit) {
      // exportable includes archived notes but excludes trash; do not expose notes
      // belonging only to unauthorized notebooks as if they were unfiled.
      for (const n of await this.bridge.core.db.notes.exportable.items()) {
        if ((await this.bridge.books(n.id)).length === 0) await consider(n);
        if (found.size >= limit) break;
      }
    }
    return [...found.values()].slice(0, limit);
  }
  async searchPage(query = '', limit = 30, offset = 0, expectedRevision?: string) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid search page');
    // Scan the full authorized result set, deduplicate, then use a stable ID order.
    // A revision prevents offsets silently skipping/repeating items after changes.
    const notes = (await this.bridge.search(query, Infinity)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const config = await this.bridge.config();
    const revision = this.hash({ query, notes, notebookIds: [...config.notebookIds].sort(), allowUnfiled: config.allowUnfiled === true });
    if (expectedRevision && expectedRevision !== revision) throw new Error('Search results changed; restart from offset 0.');
    const page = notes.slice(offset, offset + limit);
    const hasMore = offset + page.length < notes.length;
    return { notes: page, total: notes.length, offset, limit, hasMore, nextOffset: hasMore ? offset + page.length : null, revision };
  }
  async read(id: string, includeBlocks = false) {
    await this.bridge.sync(); const state = await this.bridge.snapshot(id);
    const config = await this.bridge.config();
    const tree = await notebookTree(this.bridge.core, config.notebookIds);
    const imageRefs=await Promise.all(contentImageHashes(state.content).map(async hash=>{const a=await this.bridge.core.db.attachments.attachment(hash);return {hash,id:a?.id,source:'native-image-content',metadataAvailable:!!a};}));
    const blockInventory=includeBlocks&&state.content?.type==='tiptap'?await atStage('READ_BLOCK_INVENTORY',async()=>this.blockPage(id,state,0,100,'same-synced-read')):undefined;
    return { ...state, imageRefs, notebookPaths: tree.filter(n => state.books.some((b:any)=>b.id===n.id)), ...(includeBlocks?{blockInventory:blockInventory||{supported:false,reason:'Only official tiptap content is supported'}}:{}) };
  }
  private blockPage(id:string,snapshot:any,offset:number,limit:number,readConsistency:string){
    if (snapshot.content?.type !== 'tiptap') throw new Error('Only official tiptap content is supported');
    const blocks=inspectBlocks(snapshot.content.data);
    return {id,fingerprint:snapshot.fingerprint,total:blocks.length,offset,limit,hasMore:offset+limit<blocks.length,nextOffset:offset+limit<blocks.length?offset+limit:null,blocks:blocks.slice(offset,offset+limit),writeConstraint:!snapshot.content.data.includes('data-block-id')?'LEGACY_BLOCK_IDS_REQUIRED':null,readConsistency,spacingMeaning:'single/double are native paragraph margins, not numeric line-height'};
  }
  async blocks(id: string, offset = 0, limit = 100, expectedFingerprint?:string) {
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>500)editorError('INVALID_BLOCK_PAGE','Invalid block page');
    // Explicit snapshot mode avoids another network round trip; never call stale data freshly synced.
    // Current scope and note/content eligibility are still checked on every page.
    const snapshot=expectedFingerprint?await this.bridge.snapshot(id):await this.bridge.read(id);
    if(expectedFingerprint&&snapshot.fingerprint!==expectedFingerprint)editorError('BLOCK_SNAPSHOT_CHANGED','Local note changed since the supplied fingerprint; read again before inspecting blocks');
    return atStage('READ_BLOCK_INVENTORY',async()=>this.blockPage(id,snapshot,offset,limit,expectedFingerprint?'local-fingerprint-verified; remote sync not run':'same-synced-read'));
  }
}
