export type NotebookBranch = { id:string; title:string; parentId:string|null; depth:number; path:{id:string;title:string}[]; childCount:number; parentOutsideScope?:boolean };
// Reconstruct the official relation tree, retaining source order within siblings.
// Filtering happens before metadata is returned: hidden ancestor names/IDs do not leak.
export async function notebookTree(core:any, allowedIds?:Iterable<string>):Promise<NotebookBranch[]> {
 const all:any[]=(await core.db.notebooks.all.items()).filter((n:any)=>!n.deleted&&!n.dateDeleted);
 const allowed=allowedIds?new Set(allowedIds):undefined;
 const rows=all.filter(n=>!allowed||allowed.has(n.id));
 const visible=new Map(rows.map(n=>[n.id,n]));
 const parents=new Map<string,string|undefined>(await Promise.all(rows.map(async n=>[n.id,await core.db.notebooks.parentId(n.id)] as [string,string|undefined])));
 const children=new Map<string,any[]>();
 for(const n of rows){const p=parents.get(n.id);if(p&&visible.has(p)&&p!==n.id)children.set(p,[...(children.get(p)||[]),n]);}
 const result:NotebookBranch[]=[],visited=new Set<string>();
 function walk(n:any,path:{id:string;title:string}[]){
  if(visited.has(n.id))return;visited.add(n.id);
  const ancestry=[...path,{id:n.id,title:n.title}],parent=parents.get(n.id);
  result.push({id:n.id,title:n.title,parentId:path.at(-1)?.id||null,depth:path.length,path:ancestry,childCount:(children.get(n.id)||[]).filter(c=>!visited.has(c.id)).length,...(parent&&!visible.has(parent)?{parentOutsideScope:true}:{})});
  for(const child of children.get(n.id)||[])walk(child,ancestry);
 }
 for(const n of rows){const p=parents.get(n.id);if(!p||!visible.has(p)||p===n.id)walk(n,[]);}
 // Malformed cyclic groups remain visible once each, without recursion loops.
 for(const n of rows)walk(n,[]);
 return result;
}
