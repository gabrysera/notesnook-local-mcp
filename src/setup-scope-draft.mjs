// Page-memory authorization draft only. Never persists credentials or scope.
const scope=view=>({notebookIds:[...new Set(view.selectedIds||[])],allowUnfiled:view.allowUnfiled===true,allowNotebookManagement:view.allowNotebookManagement===true});
const copy=value=>({...value,notebookIds:[...value.notebookIds]});
const same=(a,b)=>a.allowUnfiled===b.allowUnfiled&&a.allowNotebookManagement===b.allowNotebookManagement&&JSON.stringify([...a.notebookIds].sort())===JSON.stringify([...b.notebookIds].sort());
export class ScopeDraft {
 constructor(){this.saved=null;this.latest=null;this.values={notebookIds:[],allowUnfiled:false,allowNotebookManagement:false};this.revision=null;this.latestRevision=null;this.available=new Set();this.conflict=false;this.removed=0;}
 get dirty(){return !!this.saved&&!same(this.saved,this.values);}
 get empty(){return !this.values.notebookIds.length&&!this.values.allowUnfiled;}
 get selection(){return copy(this.values);}
 visible(value){return {...value,notebookIds:value.notebookIds.filter(id=>this.available.has(id))};}
 refresh(view,{committed=false}={}){
  const dirty=this.dirty,previous=this.values.notebookIds;
  if(!view.ready){this.saved=this.latest=null;this.values={notebookIds:[],allowUnfiled:false,allowNotebookManagement:false};this.conflict=false;this.removed=0;this.revision=this.latestRevision=null;return {cleared:dirty};}
  this.available=new Set(view.notebooks.map(n=>n.id));this.latest=scope(view);this.latestRevision=view.scopeRevision;
  if(!this.saved||committed||(!dirty&&!this.conflict)){
   this.saved=copy(this.latest);this.values=this.visible(this.latest);this.revision=this.latestRevision;this.conflict=false;
  }else{
   this.values=this.visible(this.values);this.conflict=this.latestRevision!==this.revision;
  }
  this.removed=[...new Set([...previous,...this.latest.notebookIds])].filter(id=>!this.available.has(id)).length;
  return {cleared:false};
 }
 capture(value){this.values=this.visible({...value,notebookIds:[...new Set(value.notebookIds)]});}
 resolve(keepDraft){
  if(!this.latest)return;
  this.saved=copy(this.latest);this.revision=this.latestRevision;
  if(!keepDraft)this.values=this.visible(this.latest);
  this.conflict=false;
 }
}
