import type {CoreSession} from './core-contract.js';
import type {AuthorizationConfig} from './authorization-service.js';
import type {NoteReader} from './note-reader.js';
export interface AuthorizedContext {readonly core:CoreSession;sync():Promise<void>;config():Promise<AuthorizationConfig>;}
export interface OperationContext extends AuthorizedContext {readonly offline:boolean;}
export interface NoteWriteContext extends OperationContext {image(id:string,attachmentId:string):Promise<{mcpImage:boolean;mimeType:string;data:string}>;snapshot(id:string):ReturnType<NoteReader['snapshot']>;}
export interface NoteReadContext extends AuthorizedContext {read(id:string,includeBlocks?:boolean):ReturnType<NoteReader['read']>;snapshot(id:string):ReturnType<NoteReader['snapshot']>;books(id:string):ReturnType<NoteReader['books']>;search(query?:string,limit?:number):ReturnType<NoteReader['search']>;}
