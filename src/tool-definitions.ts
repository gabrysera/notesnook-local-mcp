import {z} from 'zod';
import {documentSchema} from './block-schema.js';
import {richTextSchema} from './richtext.js';
import {connectionStatus} from './connection-status.js';
import type {Bridge} from './bridge.js';
const change = z.object({ id: z.string().min(1), title: z.string().min(1).max(500).optional(), tags: z.array(z.string().min(1).max(100)).max(50).optional(), notebookIds: z.array(z.string()).max(10).optional(), archived: z.boolean().optional(), richText: richTextSchema.optional(), replaceText: z.object({ find: z.string().min(1).max(10000), replace: z.string().max(10000) }).strict().optional() }).strict();
export type ToolRegistrar=(name:string,schema:any,fn:(args:any)=>Promise<any>)=>unknown;
export function registerTools(bridge:Bridge,register:ToolRegistrar){
  register('notes_search', { query: z.string().max(500).default(''), limit: z.number().int().min(1).max(100).default(30), offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(), expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional() }, a => a.offset !== undefined || a.expectedRevision !== undefined ? bridge.searchPage(a.query, a.limit, a.offset ?? 0, a.expectedRevision) : bridge.search(a.query, a.limit));
  register('notes_read', { id: z.string(), includeBlocks:z.boolean().default(false) }, a => bridge.read(a.id,a.includeBlocks));
  register('notes_preview', { changes: z.array(change).min(1).max(50) }, a => bridge.preview(a.changes));
  register('notes_apply', { planId: z.string().uuid(), confirmed: z.literal(true) }, a => bridge.apply(a.planId, a.confirmed));
  register('notes_recovery_preview', { planId: z.string().uuid() }, a => bridge.recoveryPreview(a.planId));
  register('notes_notebooks', {}, () => bridge.notebooks());
  register('notes_blocks', { id: z.string(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(500).default(100), expectedFingerprint:z.string().regex(/^[a-f0-9]{64}$/).optional() }, a => bridge.blocks(a.id, a.offset, a.limit,a.expectedFingerprint));
  const notebookChange=z.discriminatedUnion('action',[
    z.object({action:z.literal('create'),title:z.string().min(1).max(500),parentId:z.string().min(1).nullable().optional()}).strict(),
    z.object({action:z.literal('trash'),id:z.string().min(1)}).strict(),
    z.object({action:z.literal('update'),id:z.string().min(1),title:z.string().min(1).max(500).optional(),parentId:z.string().min(1).nullable().optional()}).strict()
  ]);
  register('notes_notebooks_preview',{changes:z.array(notebookChange).min(1).max(50)}, a=>bridge.notebooksPreview(a.changes));
  register('notes_notebooks_apply',{planId:z.string().uuid(),confirmed:z.literal(true)}, a=>bridge.notebooksApply(a.planId,a.confirmed));
  register('notes_notebooks_recovery_preview',{planId:z.string().uuid()}, a=>bridge.notebooksRecoveryPreview(a.planId));
  register('notes_image',{id:z.string(),attachmentId:z.string()}, a=>bridge.image(a.id,a.attachmentId));
  register('notes_create_preview',{title:z.string().min(1).max(500),text:z.string().max(100000).optional(),document:documentSchema.optional(),notebookIds:z.array(z.string()).max(10),tags:z.array(z.string().min(1).max(100)).max(50).optional()}, a=>bridge.createPreview(a));
  register('notes_create_apply',{planId:z.string().uuid(),confirmed:z.literal(true)}, a=>bridge.createApply(a.planId,a.confirmed));
  register('notes_create_recovery_preview',{planId:z.string().uuid()}, a=>bridge.createRecoveryPreview(a.planId));
  register('notes_status',{includeRuntimeInventory:z.boolean().default(false)}, a=>connectionStatus(a.includeRuntimeInventory));
  register('notes_storage_status',{}, ()=>bridge.storageStatus());
  register('notes_storage_cleanup_preview',{minAgeDays:z.number().int().min(1).max(3650).default(7),limit:z.number().int().min(1).max(1000).default(100)}, a=>bridge.storageCleanupPreview(a.minAgeDays,a.limit));
  register('notes_storage_cleanup_apply',{planId:z.string().uuid(),confirmed:z.literal(true)}, a=>bridge.storageCleanupApply(a.planId,a.confirmed));
  register('notes_operation_status',{planId:z.string().uuid()}, a=>bridge.operationStatus(a.planId));
}
