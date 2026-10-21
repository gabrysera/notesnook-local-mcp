import {katex} from './official-core.js';
import {randomBytes} from 'node:crypto';
import {contentBlockSchema,documentSchema,runsSchema,type ContentBlock} from './block-schema.js';
import {documentOf,encode,blockIndex,visible} from './richtext.js';
import {EditorError,locateEditorError,editorError} from './editor-error.js';

export const newBlockId=()=>randomBytes(12).toString('hex');
export function checkedLink(href:string){
 if(/[\u0000-\u0020\u007f]/.test(href)||href.length>2048)editorError('LINK_URL_UNSUPPORTED','Link contains whitespace or control characters');
 let url:URL;try{url=new URL(href);}catch{editorError('LINK_URL_UNSUPPORTED','Link must be an absolute supported URL');}
 if(url!.username||url!.password)editorError('LINK_URL_UNSUPPORTED','Links containing credentials are not supported');
 if(['http:','https:','mailto:'].includes(url!.protocol))return href;
 const native=href.match(/^nn:\/\/note\/([a-f0-9]{24})(\?blockId=[a-zA-Z0-9_-]{1,200})?$/i);if(native)return 'nn://note/'+native[1].toLowerCase()+(native[2]||'');
 editorError('LINK_URL_UNSUPPORTED','Only HTTP, HTTPS, mailto and authorized native note links are supported');
}
export function renderFormula(tex:string,inline=false,id=newBlockId()){
 if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(tex))editorError('FORMULA_INVALID','Formula contains an unsupported control character');
 try{katex.renderToString(tex,{throwOnError:true,trust:false,strict:'error',maxExpand:1000,maxSize:20,displayMode:!inline});}catch{editorError('FORMULA_INVALID','Formula is not supported by the pinned native TeX renderer');}
 return inline?`<span class="math-inline math-node" data-block-id="${id}">${encode(tex)}</span>`:`<div class="math-block math-node" data-block-id="${id}">${encode(tex)}</div>`;
}
export function renderRuns(input:unknown,allowLinks=true){
 return runsSchema.parse(input).map(run=>{
  if('tex'in run)return renderFormula(run.tex,true);
  let html=encode(run.text).replace(/\r\n?|\n/g,'<br/>');
  for(const [key,tag] of [['bold','strong'],['italic','em'],['underline','u'],['strike','s']])if((run as any)[key])html=`<${tag}>${html}</${tag}>`;
  const style=(run.color?`color: ${run.color};`:'')+(run.fontFamily?`font-family: ${run.fontFamily};`:'');
  if(style)html=`<span style="${encode(style)}">${html}</span>`;
  if(run.link){if(!allowLinks)editorError('LINK_NESTING_UNSUPPORTED','A link cannot contain another link');html=`<a href="${encode(checkedLink(run.link.href))}"${run.link.title?` title="${encode(run.link.title)}"`:''}>${html}</a>`;}
  return html;
 }).join('');
}
export function validateTable(node:any){
 const rows:any[]=[];for(const c of node.children||[]){if(c.name==='tr')rows.push(c);else if(['tbody','thead','tfoot'].includes(c.name))for(const r of c.children||[])if(r.name==='tr')rows.push(r);}
 if(!rows.length||rows.length>200)editorError('TABLE_GRID_UNSUPPORTED','Table requires 1–200 rows');
 const grid:boolean[][]=Array.from({length:rows.length},()=>[]);let width=0;
 for(const [ri,row] of rows.entries()){
  const cells=row.children.filter((n:any)=>['td','th'].includes(n.name));if(!cells.length&&!grid[ri].some(Boolean))editorError('TABLE_GRID_UNSUPPORTED','Table row has neither cells nor covering spans');
  let column=0;
  for(const cell of cells){while(grid[ri][column])column++;const cs=Number(cell.attribs?.colspan||1),rs=Number(cell.attribs?.rowspan||1);
   if(!Number.isInteger(cs)||!Number.isInteger(rs)||cs<1||rs<1||column+cs>100||ri+rs>rows.length)editorError('TABLE_GRID_UNSUPPORTED','Table cell span exceeds the supported grid');
   for(let r=ri;r<ri+rs;r++)for(let c=column;c<column+cs;c++){if(grid[r][c])editorError('TABLE_GRID_UNSUPPORTED','Table cell spans overlap');grid[r][c]=true;}
   column+=cs;
  }width=Math.max(width,grid[ri].length);
 }
 if(grid.some(row=>row.length!==width||Array.from({length:width},(_,i)=>row[i]).some(x=>!x)))editorError('TABLE_GRID_UNSUPPORTED','Table grid is not rectangular');
 return {rows:rows.length,columns:width};
}
export function renderContentBlock(input:ContentBlock,inline=false,image?:(id:string)=>string):string{
 const block=contentBlockSchema.parse(input);
 if(block.type==='image'){if(!image)editorError('NEW_IMAGE_UNSUPPORTED','Creation cannot import images or copy across notes');return image!(block.sourceBlockId);}
 if(block.type==='formula')return renderFormula(block.tex,inline);
 if(block.type==='bulletList'||block.type==='orderedList'){
  if(inline)editorError('BLOCK_CONTAINER_UNSUPPORTED','A list requires a block container');
  const tag=block.type==='bulletList'?'ul':'ol';return `<${tag} data-block-id="${newBlockId()}"${block.type==='orderedList'?` start="${block.start}"`:''}>${block.items.map(item=>`<li data-block-id="${newBlockId()}"><p data-block-id="${newBlockId()}">${renderRuns(item.runs)}</p></li>`).join('')}</${tag}>`;
 }
 if(block.type==='table'){
  if(inline)editorError('BLOCK_CONTAINER_UNSUPPORTED','A table requires a block container');
  const html=`<table data-block-id="${newBlockId()}"><tbody>${block.rows.map(row=>`<tr data-block-id="${newBlockId()}">${row.cells.map(cell=>{const tag=cell.header?'th':'td';return `<${tag} data-block-id="${newBlockId()}" colspan="${cell.colspan||1}" rowspan="${cell.rowspan||1}"><p data-block-id="${newBlockId()}">${renderRuns(cell.runs)}</p></${tag}>`;}).join('')}</tr>`).join('')}</tbody></table>`;
  validateTable(documentOf(html).children[0]);return html;
 }
 const inner=renderRuns(block.runs);
 if(inline){if(block.type!=='paragraph')editorError('INLINE_IMAGE_REPLACEMENT_UNSUPPORTED','An inline image accepts one text paragraph or formula');return inner;}
 const tag=block.type==='heading'?'h'+block.level:'p';return `<${tag} data-block-id="${newBlockId()}"${tag==='p'?' data-spacing="double"':' data-collapsed="false"'}>${inner}</${tag}>`;
}
export function renderDocument(input:unknown){
 if(JSON.stringify(input).length>4000000)editorError('DOCUMENT_INPUT_SIZE_LIMIT','Structured document input exceeds the supported size');
 const document=documentSchema.parse(input),html=document.blocks.map((b,i)=>{try{return renderContentBlock(b);}catch(e){if(e instanceof EditorError)throw locateEditorError(e,i,undefined,'createBlock');throw e;}}).join('');
 documentOf(html);return html;
}
export function nativeNoteLinks(html:string){
 return [...new Set(blockIndex(html).nodes.filter(n=>n.node.name==='a').map(n=>n.node.attribs.href||'').filter(h=>/^nn:\/\/note\//.test(h)).map(h=>h.split('?')[0].split('/')[3]))].sort();
}
