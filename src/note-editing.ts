import type {NoteWriteResult} from './operation-contract.js';
import {newOperationPlan} from './operation-contract.js';
import {nativeNoteLinks} from './structured-content.js';
import {editBlocks,assertStableSourceLocators} from './block-editor.js';
import {backupEditorImage,verifyEditorAssets,cachedEditorImage} from './editor-assets.js';
import {EditorError,editorError} from './editor-error.js';
import {sanitizedError} from './diagnostics.js';
import {OperationEngine} from './operation-engine.js';
import {contentImageHashes} from './image-reference.js';
import {atStage,recordFailure} from './diagnostics.js';
import { randomUUID } from 'node:crypto';
import { formatRichText, reorderSections, richTextSchema, assertProtectedUnchanged, blockIndex, isAncestor } from './richtext.js';
import { preflightRichText } from './richtext-core.js';
import type {NoteWriteContext} from './service-context.js';
export class NoteEditing {
 constructor(private readonly context:NoteWriteContext){}
  async preview(changes: any[]) {
    await atStage('PREVIEW_VALIDATE_INPUT',async()=>{
    if (!changes.length || changes.length > 50) throw new Error('Use 1–50 changes per preview');
    if (new Set(changes.map(c => c.id)).size !== changes.length) throw new Error('Duplicate note ids');
    });
    await this.context.sync();
    const config = await this.context.config();
    const items = [];
    const activeEditorAssets:{id:string;hash:string}[]=[];
    for (let change of changes) {
      await atStage('PREVIEW_VALIDATE_METADATA',async()=>{
      if (change.title !== undefined && /[\r\n]/.test(change.title)) throw new Error('Title must be one line');
      if (change.tags !== undefined) {
        const tags = [...new Set<string>(change.tags.map((t: string) => t.trim()))];
        if (tags.some(t => !t || /[\r\n]/.test(t))) throw new Error('Tags must be nonempty single-line names');
        change = { ...change, tags };
      }
      });
      const before = await this.context.snapshot(change.id);
      await atStage('PREVIEW_VALIDATE_NOTE',async()=>{if (before.note.readonly || before.note.conflicted) throw new Error('Read-only or conflicted note cannot be changed');});
      if (change.richText) {
        const rich = await atStage('PREVIEW_RICH_TEXT_INPUT',async()=>{
         if (change.replaceText || change.body !== undefined) throw new Error('Use one body editing method per note');
         if (before.content?.type !== 'tiptap') throw new Error('Only official tiptap content is supported');
         if(!before.content.data.includes('data-block-id'))editorError('LEGACY_BLOCK_IDS_REQUIRED','Official core would add block IDs during restoration; save this legacy note in the official client before body editing');
         if(JSON.stringify(change.richText).length>4000000)editorError('DOCUMENT_INPUT_SIZE_LIMIT','Rich-text edit input exceeds the supported size');
         return richTextSchema.parse(change.richText);
        });
        await atStage('PREVIEW_CHECK_FINGERPRINT',async()=>{if (rich.expectedFingerprint !== before.fingerprint) throw new Error('Note changed since block inspection; inspect again');});
        const originalNodes=blockIndex(before.content.data).nodes,originalById=new Map(originalNodes.map(n=>[n.blockId,n.node]));
        const formatted = rich.operations.length ? await atStage('PREVIEW_FORMAT_BLOCKS',async()=>formatRichText(before.content.data, rich.operations)) : { body: before.content.data, summaries: [] as any[] };
        if(rich.blockEdits?.length){
          // Legacy format operations run first; conflicting targets are rejected, never silently overwritten.
          const structuralTargets=rich.blockEdits.filter(o=>'blockId'in o).map(o=>(o as any).blockId);
          const destinations=rich.operations.flatMap(o=>o.annotations?[o.annotations.afterBlockId]:[]);
          const originalIndex=originalNodes;
          for(const operation of rich.operations){const node=originalById.get(operation.blockId);
            for(const edit of rich.blockEdits){if(edit.action==='insert'||edit.action==='listItemInsert')continue;const target=originalById.get(edit.blockId);if(node&&target&&(node===target||isAncestor(node,target)||isAncestor(target,node)))editorError('BLOCK_OPERATION_CONFLICT','Formatting and structural mutation overlap the same subtree');}}
          if(rich.operations.some(o=>structuralTargets.includes(o.blockId))||destinations.some(id=>structuralTargets.includes(id)))editorError('BLOCK_OPERATION_CONFLICT','Combine a block replacement and formatting into one controlled replacement');
          if(rich.operations.length)assertStableSourceLocators(before.content.data,formatted.body,rich.blockEdits);
          const edited=await atStage('PREVIEW_STRUCTURAL_BLOCKS',async()=>editBlocks(formatted.body,rich.blockEdits!));
          formatted.body=edited.body;formatted.summaries.push(...edited.summaries);
        }
        if (rich.sectionOrder) {
          const reordered = await atStage('PREVIEW_REORDER_SECTIONS',async()=>reorderSections(formatted.body, rich.sectionOrder!));
          formatted.body = reordered.body;
          formatted.summaries.push({ sectionOrder: reordered.afterOrder, previousSectionOrder: reordered.beforeOrder });
        }
        const structural=!!rich.blockEdits?.length||rich.operations.some(o=>originalById.get(o.blockId)?.parent?.type!=='root');
        // Existing recovery pins can be absent from the body. Preserve those relations too.
        const beforeHashes=contentImageHashes(before.content),afterHashes=contentImageHashes({type:'tiptap',data:formatted.body});
        const refs=[...before.attachmentRefs];
        if(structural)for(const hash of new Set([...beforeHashes,...afterHashes])){
          const attachment=await atStage<any>('PREVIEW_IMAGE_METADATA',()=>this.context.core.db.attachments.attachment(hash));
          if(!attachment)editorError('IMAGE_METADATA_UNAVAILABLE','Native image metadata is unavailable; structural preview refused');
          if(!refs.some(a=>a.id===attachment.id))refs.push({id:attachment.id,hash:attachment.hash});
        }
        refs.sort((a,b)=>a.id.localeCompare(b.id));
        const assets=[];
        for(const hash of beforeHashes.filter(h=>!afterHashes.includes(h))){
          const metadata=await this.context.core.db.attachments.attachment(hash);
          const cached=await atStage('PREVIEW_FIND_IMAGE_BACKUP',()=>cachedEditorImage(this.context.core,hash,metadata));
          if(cached){assets.push(cached);activeEditorAssets.push(cached);}else{
            const image=await atStage('PREVIEW_BACKUP_IMAGE',()=>this.context.image(change.id,hash));
            assets.push(await atStage('PREVIEW_SAVE_IMAGE_BACKUP',()=>backupEditorImage(this.context.core,hash,image,metadata,activeEditorAssets)));
            activeEditorAssets.push(assets.at(-1));
          }
        }
        if((await this.context.snapshot(change.id)).fingerprint!==before.fingerprint)editorError('NOTE_CHANGED_SINCE_INSPECTION','Note changed since block inspection; inspect again');
        const hasPins=before.attachmentRefs.some(a=>!beforeHashes.includes(a.hash));
        const plannedLinks=nativeNoteLinks(formatted.body),beforeLinks=nativeNoteLinks(before.content.data);
        for(const linked of plannedLinks.filter(id=>!beforeLinks.includes(id)))await this.context.snapshot(linked);
        const expectedInternalLinkIds=[];for(const linked of plannedLinks)if(await this.context.core.db.notes.exists(linked))expectedInternalLinkIds.push(linked);
        const body = await atStage('PREVIEW_CORE_PRESERVATION',()=>preflightRichText(before.content.data, formatted.body, before.attachmentRefs, structural?expectedInternalLinkIds:before.internalLinkIds,structural||hasPins));
        change = { ...change, body, formattingPreview: formatted.summaries, editorPolicy:{structural,attachmentRefs:refs,internalLinkIds:structural?expectedInternalLinkIds:before.internalLinkIds,assets,attachmentPolicy:'preserve relations, no permanent deletion'} };
      }
      if (change.notebookIds) {
        await atStage('PREVIEW_VALIDATE_DESTINATION',async()=>{
        change = { ...change, notebookIds: [...new Set<string>(change.notebookIds)] };
        if ((!change.notebookIds.length && config.allowUnfiled !== true) || change.notebookIds.some((id: string) => !config.notebookIds.includes(id))) throw new Error('Target notebooks must remain inside allowed scope');
        });
      }
      // Body replacement is deliberately constrained: refusing unsupported preservation
      // is safer than round-tripping rich HTML through a different serializer.
      if (change.replaceText) {
        await atStage('PREVIEW_REPLACE_TEXT',async()=>{
        const { find, replace } = change.replaceText;
        const html = before.content?.data;
        if (!html || !find || /[<>&]/.test(find + replace) || /<(img|a|video|audio|object|iframe|table|pre|code)\b|data-(hash|attachment)/i.test(html)) throw new Error('Cannot prove attachment/format preservation for this body edit');
        const segments = html.split(/(<[^>]*>)/g);
        let hits = 0;
        for (let i = 0; i < segments.length; i += 2) {
          hits += segments[i].split(find).length - 1;
          segments[i] = segments[i].split(find).join(replace);
        }
        if (hits !== 1) throw new Error('Text replacement requires exactly one plain-text match');
        change = { ...change, body: segments.join('') };
        });
      }
      items.push({ change, before });
    }
    const plan = newOperationPlan('plan',{ id: randomUUID(), status: 'preview', createdAt: Date.now(), items });
    await atStage('SAVE_PREVIEW',()=>this.context.core.storage.write(`plan:${plan.id}`, plan));
    return { planId: plan.id, expiresInMinutes: 30, changes: items.map(({ change, before }) => ({ id: change.id, before: { title: before.note.title, tags: before.tags, notebookIds: before.books.map((b: any) => b.id), archived: !!before.note.archived, body: change.body!==undefined ? before.content.data : undefined }, after: change })) };
  }
  async apply(planId: string, confirmed: boolean) {
    if (!confirmed) throw new Error('Explicit confirmation required');
    const plan = await this.context.core.storage.read(`plan:${planId}`);
    if (!plan || plan.status !== 'preview' || Date.now() - plan.createdAt > 1800000) throw new Error('Plan expired, consumed or unavailable');
    await this.context.sync();
    const engine=new OperationEngine(this.context.core);
    await engine.begin(`plan:${planId}`,plan,confirmed);
    const results: NoteWriteResult[] = [];
    for (const { change, before } of plan.items) {
      let touched = false;
      try {
        const now = await this.context.snapshot(change.id);
        if (now.fingerprint !== before.fingerprint) { results.push({ id: change.id, status: 'skipped-changed' }); continue; }
        const config = await this.context.config();
        if (change.notebookIds !== undefined && ((!change.notebookIds.length && config.allowUnfiled !== true) || change.notebookIds.some((id: string) => !config.notebookIds.includes(id)))) throw new Error('Destination authorization changed; replan locally');
        await atStage('VERIFY_IMAGE_RECOVERY_ASSETS',()=>verifyEditorAssets(this.context.core,change.editorPolicy?.assets));
        for(const linked of change.editorPolicy?.internalLinkIds||[])if(!change.restoreBody&&!before.internalLinkIds.includes(linked))await this.context.snapshot(linked);
        const db = this.context.core.db;
        touched = true;
        const committed=await engine.unit(`plan:${planId}`,change.id,async()=>{
        if (change.title !== undefined || change.body !== undefined) await db.notes.add({ id: change.id,
          ...(change.title !== undefined ? { title: change.title } : {}),
          ...(change.body !== undefined ? { content: { type: before.content.type, data: change.body } } : {}) });
        if(change.editorPolicy){
          // Core unlinks body-absent hashes. Re-pin original attachments inside the SAME SQL transaction.
          for(const ref of change.editorPolicy.attachmentRefs){
            const attachment=await db.attachments.attachment(ref.id);
            if(!attachment||attachment.hash!==ref.hash)editorError('IMAGE_METADATA_CHANGED','Image metadata changed since preview; no note write committed');
            await db.relations.add({id:change.id,type:'note'},{id:ref.id,type:'attachment'});
          }
        }
        if (change.archived !== undefined) await db.notes.archive(change.archived, change.id);
        if (change.tags !== undefined) {
          for (const t of now.tags) await db.relations.unlink({ id: t.id, type: 'tag' }, { id: change.id, type: 'note' });
          for (const title of [...new Set(change.tags)] as string[]) {
            const tag = await db.tags.find(title);
            const id = tag?.id || await db.tags.add({ title });
            await db.relations.add({ id, type: 'tag' }, { id: change.id, type: 'note' });
          }
        }
        if (change.notebookIds !== undefined) {
          for (const b of now.books) if (!change.notebookIds.includes(b.id)) await db.notes.removeFromNotebook(b.id, change.id);
          for (const id of new Set<string>(change.notebookIds)) await db.notes.addToNotebook(id, change.id);
        }
        const after = await this.context.snapshot(change.id);
        if (change.richText || change.restoreBody) {
          assertProtectedUnchanged(change.editorPolicy?.structural ? change.body : before.content.data, after.content?.data || '');
          if (after.content?.data !== change.body || JSON.stringify(after.attachmentRefs) !== JSON.stringify(change.editorPolicy?.attachmentRefs || before.attachmentRefs) || JSON.stringify(after.internalLinkIds) !== JSON.stringify(change.editorPolicy?.internalLinkIds || before.internalLinkIds)) throw new Error('Rich-text preservation verification failed; consult encrypted backup');
        }
        if (change.body===undefined && after.content?.data !== before.content?.data) throw new Error('Unexpected content change');
        return {after,before};
        });
        plan.items.find((i: any) => i.change.id === change.id).after = committed.after;
        results.push({ id: change.id, status: 'saved-locally', fingerprint: committed.after.fingerprint, fingerprintScope: 'local-commit' });
      } catch(e) { recordFailure(e,'NOTE_WRITE');results.push({ id: change.id, status: touched ? 'rolled-back' : 'skipped-unavailable',diagnostic:sanitizedError(e),...(e instanceof EditorError?{location:e.location}:{}) }); }
      plan.results = results;
      await engine.save(`plan:${planId}`,plan);
    }
    plan.results=results;
    const synced=await engine.finish(`plan:${planId}`,plan,()=>this.context.sync(),this.context.offline);
    return { planId, syncCompleted: synced, results, raceLimit: 'Remote changes can still race between fetch and push; verify in the official client.' };
  }
  async recoveryPreview(planId: string) {
    const plan = await this.context.core.storage.read(`plan:${planId}`);
    if(plan)await new OperationEngine(this.context.core).reconcile(`plan:${planId}`,plan,async receipts=>{
     for(const item of plan.items){const r=receipts.find(r=>r.unit===item.change.id);if(r)item.after=r.result.after;}
     plan.results=plan.items.map((item:any)=>({id:item.change.id,status:receipts.some(r=>r.unit===item.change.id)?'saved-locally':'not-committed'}));
    });
    if (!plan || plan.status !== 'consumed') throw new Error('Completed recovery record unavailable');
    const changes = [];
    for (const item of plan.items) {
      if (!item.after) continue;
      await this.context.sync();
      const current = await this.context.snapshot(item.change.id);
      if (current.fingerprint !== item.after.fingerprint) throw new Error('Note changed since this operation; recovery requires replanning');
      changes.push({ id: item.change.id, title: item.before.note.title, tags: item.before.tags.map((t: any) => t.title), notebookIds: item.before.books.map((b: any) => b.id), archived: !!item.before.note.archived });
    }
    if(!changes.length)throw new Error('No committed changes are available to recover.');
    const preview = await this.preview(changes);
    const restorePlan = await this.context.core.storage.read(`plan:${preview.planId}`);
    for (const item of restorePlan.items) {
      const original = plan.items.find((i: any) => i.change.id === item.change.id);
      if (item.before.fingerprint !== original.after.fingerprint) {
        restorePlan.status = 'invalidated';
        await this.context.core.storage.write(`plan:${preview.planId}`, restorePlan);
        throw new Error('Note changed while recovery was being prepared');
      }
      if (original.change.body!==undefined) {
        item.change.body = original.change.richText || original.change.restoreBody
          ? await preflightRichText(item.before.content.data, original.before.content.data, item.before.attachmentRefs, original.change.editorPolicy?original.before.internalLinkIds:item.before.internalLinkIds,!!original.change.editorPolicy)
          : original.before.content.data;
        item.change.restoreBody = !!(original.change.richText || original.change.restoreBody);
        if(original.change.editorPolicy)item.change.editorPolicy={structural:true,attachmentRefs:item.before.attachmentRefs,internalLinkIds:original.before.internalLinkIds,assets:original.change.editorPolicy.assets,attachmentPolicy:'preserve relations, no permanent deletion'};
      }
    }
    await this.context.core.storage.write(`plan:${preview.planId}`, restorePlan);
    return { ...preview, bodyRestorations: restorePlan.items.filter((i: any) => i.change.body!==undefined).map((i: any) => ({ id: i.change.id, body: i.change.body })) };
  }
}
