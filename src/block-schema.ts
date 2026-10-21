import { z } from 'zod';
const id = z.string().min(1).max(200);
const textRun=z.object({
 text:z.string().max(100000),bold:z.boolean().optional(),italic:z.boolean().optional(),underline:z.boolean().optional(),strike:z.boolean().optional(),
 color:z.string().regex(/^#[a-f0-9]{6}$/i).optional(),fontFamily:z.string().regex(/^[\p{L}\p{N} ,_-]{1,100}$/u).optional(),
 link:z.object({href:z.string().min(1).max(2048),title:z.string().max(500).optional()}).strict().optional()
}).strict();
export const inlineRunSchema=z.union([textRun,z.object({tex:z.string().min(1).max(10000)}).strict()]);
export const runsSchema=z.array(inlineRunSchema).max(500);
export const listItemSchema=z.object({runs:runsSchema}).strict();
export const tableCellSchema=z.object({runs:runsSchema,header:z.boolean().optional(),colspan:z.number().int().min(1).max(100).optional(),rowspan:z.number().int().min(1).max(200).optional()}).strict();
export const contentBlockSchema=z.discriminatedUnion('type',[
 z.object({type:z.literal('paragraph'),runs:runsSchema}).strict(),
 z.object({type:z.literal('heading'),level:z.number().int().min(1).max(6),runs:runsSchema}).strict(),
 z.object({type:z.literal('image'),sourceBlockId:id}).strict(),
 z.object({type:z.literal('formula'),tex:z.string().min(1).max(10000)}).strict(),
 z.object({type:z.literal('bulletList'),items:z.array(listItemSchema).min(1).max(1000)}).strict(),
 z.object({type:z.literal('orderedList'),start:z.number().int().min(1).max(1000000).default(1),items:z.array(listItemSchema).min(1).max(1000)}).strict(),
 z.object({type:z.literal('table'),rows:z.array(z.object({cells:z.array(tableCellSchema).max(100)}).strict()).min(1).max(200)}).strict()
]);
export const documentSchema=z.object({blocks:z.array(contentBlockSchema).min(1).max(1000)}).strict();
const position = z.object({anchorBlockId:id.nullable(), side:z.enum(['before','after'])}).strict();
export const blockEditSchema = z.discriminatedUnion('action', [
 z.object({action:z.literal('insert'),position,blocks:z.array(contentBlockSchema).min(1).max(500)}).strict(),
 z.object({action:z.literal('delete'),blockId:id}).strict(),
 z.object({action:z.literal('replace'),blockId:id,blocks:z.array(contentBlockSchema).min(1).max(500)}).strict(),
 z.object({action:z.literal('move'),blockId:id,position}).strict(),
 z.object({action:z.literal('formulaUpdate'),blockId:id,tex:z.string().min(1).max(10000)}).strict(),
 z.object({action:z.literal('linkUpdate'),blockId:id,href:z.string().min(1).max(2048).optional(),runs:runsSchema.optional()}).strict(),
 z.object({action:z.literal('listItemInsert'),blockId:id,index:z.number().int().min(0).max(1000),runs:runsSchema}).strict(),
 z.object({action:z.literal('listItemUpdate'),blockId:id,runs:runsSchema}).strict(),
 z.object({action:z.literal('listItemDelete'),blockId:id}).strict(),
 z.object({action:z.literal('listItemMove'),blockId:id,listId:id,index:z.number().int().min(0).max(1000)}).strict(),
 z.object({action:z.literal('tableCellUpdate'),blockId:id,runs:runsSchema}).strict(),
 z.object({action:z.literal('imageToText'),blockId:id,transcription:z.string().min(1).max(100000),as:z.enum(['text','formula']).default('text')}).strict()
]);
export type BlockEdit = z.infer<typeof blockEditSchema>;
export type ContentBlock = z.infer<typeof contentBlockSchema>;
