// Only fixed codes/messages and bounded location metadata. No text or raw exceptions.
export class EditorError extends Error {
 constructor(public code:string, message:string, public location:{operationIndex?:number;blockId?:string;opType?:string}={}) {super(message);}
}
export function editorError(code:string,message:string):never {throw new EditorError(code,message);}
export function locateEditorError(e:any,operationIndex:number,blockId:string|undefined,opType:string) {
 if(e instanceof EditorError){e.location={operationIndex,blockId,opType};return e;}
 return e;
}
