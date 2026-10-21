import {renderContentBlock,renderFormula,renderRuns,checkedLink,validateTable,newBlockId} from './structured-content.js';
import { z } from 'zod';
import { blockEditSchema, type BlockEdit, type ContentBlock } from './block-schema.js';
import { blockIndex, encode, inspectBlocks, range, setAttr, tagEnd, protectedMarkup } from './richtext.js';
import { EditorError, editorError, locateEditorError } from './editor-error.js';
function validBlockParent(n:any){return n?.type==='root'||['li','td','th','blockquote'].includes(n?.name);}
function sourceRange(html:string,n:any){
 if(['img','hr'].includes(n.name))return {start:n.startIndex,end:tagEnd(html,n.startIndex),raw:html.slice(n.startIndex,tagEnd(html,n.startIndex))};
 try{return range(html,n);}catch{editorError('BLOCK_MALFORMED','Block has an implicit or malformed closing tag');}
}
// Mixed formatting runs before structural compilation. A source locator remains
// usable only when structural identity/order and the referenced bytes survived.
export function assertStableSourceLocators(before:string,after:string,edits:BlockEdit[]){
 const references=new Set<string>();
 const scan=(value:unknown)=>{if(!value||typeof value!=='object')return;for(const [key,item] of Object.entries(value)){if(['blockId','anchorBlockId','listId','sourceBlockId'].includes(key)&&typeof item==='string'&&item.startsWith('@source:'))references.add(item);else if(item&&typeof item==='object')scan(item);}};
 scan(edits);if(!references.size)return;
 const a=blockIndex(before).nodes,b=blockIndex(after).nodes;
 const refuse=()=>editorError('BLOCK_LOCATOR_CHANGED','Formatting changed source-locator structure or content; inspect again or use a controlled replacement');
 if(a.length!==b.length||a.some((node,i)=>node.node.name!==b[i].node.name||node.nativeBlockId!==b[i].nativeBlockId))refuse();
 const parents=(nodes:typeof a)=>{const order=new Map(nodes.map(n=>[n.node,n.order]));return nodes.map(n=>{for(let parent=n.node.parent;parent;parent=parent.parent)if(order.has(parent))return order.get(parent);return -1;});};
 const leftParents=parents(a),rightParents=parents(b);if(leftParents.some((parent,i)=>parent!==rightParents[i]))refuse();
 const original=new Map(a.map(n=>[n.blockId,n])),formatted=new Map(b.map(n=>[n.blockId,n]));
 for(const id of references){const left=original.get(id),right=formatted.get(id);if(!left||!right||left.order!==right.order)refuse();if(before.slice(left!.node.startIndex,left!.node.endIndex+1)!==after.slice(right!.node.startIndex,right!.node.endIndex+1))refuse();}
}
export function editBlocks(html:string,input:BlockEdit[]){
 if(JSON.stringify(input).length>4000000)editorError('DOCUMENT_INPUT_SIZE_LIMIT','Structured edit input exceeds the supported size');
 const edits=z.array(blockEditSchema).min(1).max(1000).parse(input),{nodes}=blockIndex(html),inspection=inspectBlocks(html);
 const byId=new Map(nodes.map(n=>[n.blockId,n])),byNode=new Map(nodes.map(n=>[n.node,n])),infoById=new Map(inspection.map(n=>[n.blockId,n]));
 const resolve=(id:string)=>{const result=byId.get(id);if(!result)editorError('BLOCK_NOT_FOUND','Block locator is stale or unavailable');return result!;};
 const patches:{start:number;end:number;replacement:string;sequence:number}[]=[], touched=new Set<string>(),anchors=new Set<string>(),summaries:any[]=[];
 const render=(block:ContentBlock,inline=false)=>renderContentBlock(block,inline,id=>{
  const {node,blockId}=resolve(id);if(node.name!=='img'||!infoById.get(blockId)?.capabilities.imageToText)editorError('IMAGE_SOURCE_UNSUPPORTED','Image source must be a readable ordinary image in this note');
  if(!/^[a-f0-9]{16,128}$/i.test(node.attribs['data-hash']||''))editorError('IMAGE_REFERENCE_UNSUPPORTED','Image has no supported native attachment hash');
  return setAttr(sourceRange(html,node).raw,'data-block-id',newBlockId());
 });
 const ordinaryList=(node:any)=>{
  if(!['ul','ol'].includes(node?.name)||/checklist|outline/.test(node.attribs?.class||''))editorError('LIST_CONTAINER_UNSUPPORTED','Use an ordinary bullet or numbered list');
  return node.children.filter((n:any)=>n.name==='li');
 };
 for(const [operationIndex,op] of edits.entries()){
  try{
   const target='blockId' in op?resolve(op.blockId):null,entry=target?infoById.get(target.blockId):null;
   let beforeHtml='',afterHtml='',source:any;
   if(target){
    if(op.action!=='listItemInsert'&&touched.has(target.blockId))editorError('BLOCK_OPERATION_CONFLICT','A block may have only one structural mutation per preview');
    if(op.action==='listItemInsert')anchors.add(target.blockId);else touched.add(target.blockId);source=sourceRange(html,target.node);beforeHtml=source.raw;
    const capability=op.action==='imageToText'?'imageToText':op.action;
    const special=['formulaUpdate','linkUpdate','listItemInsert','listItemUpdate','listItemDelete','listItemMove','tableCellUpdate'].includes(op.action);
    for(let n=target.node;n&&n.type!=='root';n=n.parent)if(n.attribs?.['data-hidden']==='true'||n.attribs?.['data-collapsed']==='true')editorError('BLOCK_HIDDEN','Hidden or collapsed blocks require manual review');
    if(!special&&!entry?.capabilities[capability])editorError(entry?.restrictionCode||'BLOCK_OPERATION_UNSUPPORTED','This block or container does not support the requested structural operation');
   }
   if(op.action==='formulaUpdate'){
    if(!((target!.node.name==='div'&&/(?:^|\s)math-block(?:\s|$)/.test(target!.node.attribs?.class||''))||(target!.node.name==='span'&&/(?:^|\s)math-inline(?:\s|$)/.test(target!.node.attribs?.class||'')))||!target!.node.children.every((n:any)=>n.type==='text'))editorError('FORMULA_TARGET_UNSUPPORTED','Target must be a native plain-TeX formula');
    renderFormula(op.tex,target!.node.name==='span');afterHtml=(source as any).open+encode(op.tex)+(source as any).closing;
    patches.push({...source,replacement:afterHtml,sequence:operationIndex});
   }else if(op.action==='linkUpdate'){
    if(target!.node.name!=='a'||op.href===undefined&&op.runs===undefined)editorError('LINK_TARGET_UNSUPPORTED','Select a link and provide its address or text');
    if(op.runs&&target!.node.children.some((n:any)=>!['text','tag'].includes(n.type)))editorError('LINK_TARGET_UNSUPPORTED','Link content has unsupported nodes');
    if(op.runs&&protectedMarkup((source as any).inner).length)editorError('LINK_MEDIA_PROTECTED','Update only the address when link text contains protected media, code or formulas');
    const open=op.href!==undefined?setAttr((source as any).open,'href',checkedLink(op.href)):(source as any).open;
    afterHtml=open+(op.runs?renderRuns(op.runs,false):(source as any).inner)+(source as any).closing;patches.push({...source,replacement:afterHtml,sequence:operationIndex});
   }else if(op.action==='listItemInsert'){
    const items=ordinaryList(target!.node);if(op.index>items.length)editorError('LIST_INDEX_INVALID','List insertion index is outside the direct item range');
    const at=op.index<items.length?sourceRange(html,items[op.index]).start:source.end-(source as any).closing.length;
    afterHtml=`<li data-block-id="${newBlockId()}"><p data-block-id="${newBlockId()}">${renderRuns(op.runs)}</p></li>`;patches.push({start:at,end:at,replacement:afterHtml,sequence:operationIndex});
   }else if(op.action==='listItemUpdate'||op.action==='listItemDelete'||op.action==='listItemMove'){
    const node=target!.node;if(node.name!=='li')editorError('LIST_ITEM_TARGET_UNSUPPORTED','Target must be a direct list item');
    const items=ordinaryList(node.parent);
    if(op.action==='listItemUpdate'){
     const p=node.children.find((n:any)=>n.name==='p');if(!p)editorError('LIST_ITEM_TARGET_UNSUPPORTED','List item has no leading paragraph');source=sourceRange(html,p);beforeHtml=source.raw;
     afterHtml=(source as any).open+renderRuns(op.runs)+(source as any).closing;patches.push({...source,replacement:afterHtml,sequence:operationIndex});
    }else{
     if(items.length===1){if(op.action==='listItemMove'&&resolve(op.listId).node===node.parent)editorError('LIST_MOVE_NOOP','The only list item cannot move within its own list');const parent=byNode.get(node.parent);if(parent)touched.add(parent.blockId);source=sourceRange(html,node.parent);beforeHtml=source.raw;}
     if(op.action==='listItemMove'){
      const destination=resolve(op.listId),destItems=ordinaryList(destination.node);anchors.add(destination.blockId);
      if(op.index>destItems.length)editorError('LIST_INDEX_INVALID','List insertion index is outside the direct item range');
      for(let p=destination.node;p&&p.type!=='root';p=p.parent){if(p===node)editorError('BLOCK_OPERATION_OVERLAP','A list item cannot move into its own descendant');if(p.attribs?.['data-hidden']==='true'||p.attribs?.['data-collapsed']==='true')editorError('BLOCK_HIDDEN','Hidden or collapsed blocks require manual review');}
      const destinationSource=sourceRange(html,destination.node),at=op.index<destItems.length?sourceRange(html,destItems[op.index]).start:destinationSource.end-(destinationSource as any).closing.length;
      if(at>source.start&&at<source.end)editorError('BLOCK_OPERATION_OVERLAP','Move destination overlaps its source');
      const moved=sourceRange(html,node).raw;patches.push({start:at,end:at,replacement:moved,sequence:operationIndex});afterHtml=moved;
     }
     patches.push({...source,replacement:'',sequence:operationIndex});
    }
   }else if(op.action==='tableCellUpdate'){
    if(!['td','th'].includes(target!.node.name))editorError('TABLE_CELL_TARGET_UNSUPPORTED','Target must be one native table cell');
    let table=target!.node.parent;while(table&&table.name!=='table')table=table.parent;if(!table)editorError('TABLE_GRID_UNSUPPORTED','Cell is outside a table');validateTable(table);
    afterHtml=(source as any).open+`<p data-block-id="${newBlockId()}">${renderRuns(op.runs)}</p>`+(source as any).closing;patches.push({...source,replacement:afterHtml,sequence:operationIndex});
   }else if(op.action==='insert'||op.action==='move'){
    const anchor=op.position.anchorBlockId===null?null:resolve(op.position.anchorBlockId);
    if(anchor){anchors.add(anchor.blockId);if(!validBlockParent(anchor.node.parent))editorError('BLOCK_ANCHOR_UNSUPPORTED','Insertion and move anchors require an ordinary block container');if(infoById.get(anchor.blockId)?.restrictionCode==='BLOCK_HIDDEN')editorError('BLOCK_HIDDEN','Hidden or collapsed blocks require manual review');}
    if(op.action==='move'&&anchor?.blockId===target?.blockId)editorError('BLOCK_OPERATION_CONFLICT','Move destination cannot be its own source');
    const at=anchor?(op.position.side==='before'?sourceRange(html,anchor.node).start:sourceRange(html,anchor.node).end):(op.position.side==='before'?0:html.length);
    afterHtml=op.action==='move'?beforeHtml:op.blocks.map(b=>render(b)).join('');
    patches.push({start:at,end:at,replacement:afterHtml,sequence:operationIndex});
    if(op.action==='move')patches.push({...source,replacement:'',sequence:operationIndex});
   }else if(op.action==='delete')patches.push({...source,replacement:'',sequence:operationIndex});
   else{
    const inline=target!.node.parent?.type!=='root'&&(target!.node.name==='img'||target!.node.name==='span');
    const blocks=op.action==='imageToText'?(op.as==='formula'?[{type:'formula',tex:op.transcription} as const]:[{type:'paragraph',runs:[{text:op.transcription}]} as const]):op.blocks;
    if(inline&&blocks.length!==1)editorError('INLINE_IMAGE_REPLACEMENT_UNSUPPORTED','An inline image accepts one text paragraph or formula');
    afterHtml=blocks.map(b=>render(b,inline)).join('');
    patches.push({...source,replacement:afterHtml,sequence:operationIndex});
   }
   summaries.push({operationIndex,action:op.action,blockId:target?.blockId,order:entry?.order,parentBlockId:entry?.parentBlockId,beforeHtml,afterHtml,
    ...(target?.node.name==='img'?{originalImage:{blockId:target.blockId,hash:target.node.attribs['data-hash'],readWith:'notes_image'},attachmentPolicy:'retain attachment relation and encrypted recovery asset; no permanent deletion'}:{}),
    ...(op.action==='imageToText'?{transcription:op.transcription,transcriptionType:op.as,position:'original image source position'}:{}),...('position'in op?{position:op.position}:{})});
  }catch(e){if(e instanceof EditorError)throw locateEditorError(e,operationIndex,'blockId'in op?op.blockId:'position'in op?op.position.anchorBlockId||undefined:undefined,op.action);throw e;}
 }
 // Anchors remain fixed in the original document. Refuse order-dependent interpretations.
 if([...anchors].some(id=>touched.has(id))){let i=edits.findIndex(o=>'position'in o&&o.position.anchorBlockId!==null&&touched.has(o.position.anchorBlockId)||o.action==='listItemInsert'&&touched.has(o.blockId)||o.action==='listItemMove'&&touched.has(o.listId));if(i<0)i=0;const op=edits[i];throw locateEditorError(new EditorError('BLOCK_OPERATION_CONFLICT','A destination anchor cannot also be moved, deleted or replaced'),i,'position'in op?op.position.anchorBlockId||undefined:undefined,op.action);}
 const changes=patches.filter(p=>p.end>p.start).sort((a,b)=>a.start-b.start);
 for(let i=1;i<changes.length;i++)if(changes[i].start<changes[i-1].end)throw locateEditorError(new EditorError('BLOCK_OPERATION_OVERLAP','Structural operations overlap a parent and child'),changes[i].sequence,'blockId'in edits[changes[i].sequence]?(edits[changes[i].sequence] as any).blockId:undefined,edits[changes[i].sequence].action);
 for(const p of patches.filter(p=>p.start===p.end))if(changes.some(c=>p.start>c.start&&p.start<c.end))throw locateEditorError(new EditorError('BLOCK_OPERATION_OVERLAP','Insertion overlaps a modified block'),p.sequence,'blockId'in edits[p.sequence]?(edits[p.sequence] as any).blockId:undefined,edits[p.sequence].action);
 // Group insertions at a shared boundary so request order is preserved.
 const inserts=new Map<number,typeof patches>();
 for(const p of patches.filter(p=>p.start===p.end)){const group=inserts.get(p.start)||[];group.push(p);inserts.set(p.start,group);}
 const combined=[...changes,...[...inserts].map(([start,group])=>({start,end:start,replacement:group.sort((a,b)=>a.sequence-b.sequence).map(p=>p.replacement).join(''),sequence:0}))];
 combined.sort((a,b)=>b.start-a.start||b.end-a.end);
 let body=html;for(const p of combined)body=body.slice(0,p.start)+p.replacement+body.slice(p.end);
 if(!body.trim()){body=`<p data-block-id="${newBlockId()}"></p>`;summaries.push({documentPlaceholder:true,afterHtml:body});}
 if(body.length>2_000_000)editorError('DOCUMENT_SIZE_LIMIT','Rich-text document exceeds 2MB');
 const changedIds=new Set<string>([...touched,...anchors]);for(const id of [...changedIds]){const entry=byId.get(id);for(let p=entry?.node.parent;p;p=p.parent){const parent=byNode.get(p);if(parent)changedIds.add(parent.blockId);}}
 const finalIndex=blockIndex(body);
 for(const {node:n,blockId} of finalIndex.nodes){
  if(!changedIds.has(blockId)&&byId.has(blockId))continue;
  if(['ul','ol'].includes(n.name)&&!/checklist|outline/.test(n.attribs?.class||'')){
   const children=n.children.filter((c:any)=>c.type==='tag');
   if(!children.length||children.some((c:any)=>c.name!=='li'))editorError('LIST_STRUCTURE_INVALID','An ordinary list requires direct list items');
  }
  if(n.name==='li'&&['ul','ol'].includes(n.parent?.name)&&!/checklist|outline/.test(n.parent.attribs?.class||'')){
   if(n.children.find((c:any)=>c.type==='tag')?.name!=='p')editorError('LIST_STRUCTURE_INVALID','An ordinary list item requires a leading paragraph');
  }
  if(['td','th'].includes(n.name)&&!n.children.some((c:any)=>c.type==='tag'))editorError('TABLE_CELL_EMPTY','A table cell requires at least one content block');
 }
 const newImages=inspectBlocks(body).filter(b=>b.kind==='image'),oldImages=inspection.filter(b=>b.kind==='image');
 return {body,summaries,removedImageHashes:[...new Set(oldImages.map(b=>b.imageRef?.hash).filter((h):h is string=>!!h&&!newImages.some(n=>n.imageRef?.hash===h)))]};
}
