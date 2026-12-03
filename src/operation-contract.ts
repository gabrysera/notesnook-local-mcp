import {z} from 'zod';
import {EditorError} from './editor-error.js';
export const operationKinds=['plan','create-plan','create-undo','notebook-plan','notebook-trash','storage-cleanup','diary-dates'] as const;
export type OperationKind=typeof operationKinds[number];
const common={recordVersion:z.literal(1),status:z.enum(['preview','executing','consumed','failed','invalidated']),createdAt:z.number().int().nonnegative(),id:z.string().min(1)};
const snapshot=z.looseObject({fingerprint:z.string().regex(/^[a-f0-9]{64}$/),note:z.looseObject({}),books:z.array(z.looseObject({id:z.string()})),tags:z.array(z.looseObject({title:z.string()}))});
export const operationPlanSchema=z.discriminatedUnion('operationKind',[
 z.looseObject({...common,operationKind:z.literal('plan'),items:z.array(z.looseObject({change:z.looseObject({id:z.string()}),before:snapshot,after:snapshot.optional()})).min(1).max(50)}),
 z.looseObject({...common,operationKind:z.literal('create-plan'),noteId:z.string(),body:z.string(),input:z.looseObject({title:z.string(),notebookIds:z.array(z.string())}),scopeHash:z.string()}),
 z.looseObject({...common,operationKind:z.literal('create-undo'),noteId:z.string(),fingerprint:z.string()}),
 z.looseObject({...common,operationKind:z.literal('notebook-plan'),beforeRevision:z.string(),items:z.array(z.looseObject({change:z.looseObject({action:z.string()})}))}),
 z.looseObject({...common,operationKind:z.literal('notebook-trash'),revisionVersion:z.union([z.literal(1),z.literal(2)]).optional(),action:z.enum(['trash','restore']),ids:z.array(z.string()),books:z.array(z.looseObject({})),beforeRevision:z.string()}),
 z.looseObject({...common,operationKind:z.literal('storage-cleanup'),cutoff:z.number(),candidates:z.array(z.looseObject({}))}),
 z.looseObject({...common,operationKind:z.literal('diary-dates'),notebookId:z.string(),timeZone:z.string(),recoveryOf:z.string().optional(),changes:z.array(z.object({id:z.string(),title:z.string(),before:z.number().int(),after:z.number().int(),modified:z.number().int(),afterModified:z.number().int().optional()})).min(1)})
]);
export type OperationPlan=z.infer<typeof operationPlanSchema>;
export type NoteEditPlan=Extract<OperationPlan,{operationKind:'plan'}>;
export type NoteWriteResult={id:string;status:'saved-locally';fingerprint:string;fingerprintScope:'local-commit'}|{id:string;status:'skipped-changed'|'rolled-back'|'skipped-unavailable';fingerprint?:never;fingerprintScope?:never;diagnostic?:{type:string;code:string};location?:{operationIndex?:number;blockId?:string;opType?:string}};
export function newOperationPlan<K extends OperationKind,T extends {id:string;createdAt:number;status:string}>(kind:K,plan:T){return {...plan,recordVersion:1 as const,operationKind:kind};}
// Historical unversioned records retain their original migration/recovery checks.
// Never coerce or silently migrate a future/unknown version into this contract.
export function validateOperationPlan(key:string,value:unknown):void{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new EditorError('OPERATION_RECORD_INVALID','Operation record is invalid');
 const record=value as Record<string,unknown>;
 if(record.recordVersion===undefined&&record.operationKind===undefined)return;
 if(!operationPlanSchema.safeParse(value).success||record.operationKind!==key.split(':')[0])throw new EditorError('OPERATION_RECORD_INVALID','Operation record version or structure is unsupported; local review required');
}
