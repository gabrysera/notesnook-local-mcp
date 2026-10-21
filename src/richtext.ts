import {parseDocument} from './official-core.js';
import { knownOperationError } from './operation-errors.js';
import { blockEditSchema } from './block-schema.js';
import { EditorError, editorError, locateEditorError } from './editor-error.js';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

export const encode = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const formatOperationSchema = z.object({
  blockId: z.string().min(1).max(200),
  headingLevel: z.number().int().min(0).max(6).optional(),
  alignment: z.enum(['left', 'center', 'right', 'justify']).optional(),
  paragraphSpacing: z.enum(['single', 'double']).optional(),
  lines: z.array(z.string().max(10000).refine(s => !/[\r\n]/.test(s), 'Each entry must be one line')).min(1).max(200).optional(),
  lineMode: z.enum(['breaks', 'paragraphs']).optional(),
  direction: z.enum(['ltr']).optional(),
  flattenFontSpans: z.boolean().optional(),
  textEdits: z.array(z.object({ find: z.string().min(1).max(10000), replace: z.string().max(10000), format: z.enum(['inherit-start','plain']).optional() }).strict()).min(1).max(50).optional(),
  normalizeWhitespace: z.boolean().optional(),
  removeEmpty: z.boolean().optional(),
  dividerAfter: z.boolean().optional(),
  annotations: z.object({ fragments: z.array(z.string().min(1).max(2000)).min(1).max(30), afterBlockId: z.string().min(1).max(200) }).strict().optional()
}).strict().refine(o => o.headingLevel !== undefined || o.alignment !== undefined || o.paragraphSpacing !== undefined || o.lines !== undefined || o.direction !== undefined || o.flattenFontSpans || o.textEdits || o.normalizeWhitespace || o.removeEmpty || o.dividerAfter || o.annotations, 'Empty formatting operation').refine(o => !o.lineMode || !!o.lines, 'lineMode requires lines');
export const richTextSchema = z.object({ expectedFingerprint: z.string().regex(/^[0-9a-f]{64}$/), operations: z.array(formatOperationSchema).max(1000).default([]), blockEdits: z.array(blockEditSchema).max(1000).optional(), sectionOrder: z.array(z.string().min(1).max(200)).min(2).max(100).optional() }).strict().refine(r => r.operations.length > 0 || !!r.blockEdits?.length || !!r.sectionOrder, 'No edit requested');
export type FormatOperation = z.infer<typeof formatOperationSchema>;
const BLOCK = /^(p|h[1-6])$/;
const PROTECTED = new Set(['img', 'audio', 'video', 'source', 'iframe', 'object', 'embed', 'table', 'pre', 'code', 'a', 'svg', 'math']);
export const documentOf = (html: string) => {
  if (html.length > 2_000_000) throw new Error('Rich-text document exceeds 2MB');
  const doc=parseDocument(html, { withStartIndices: true, withEndIndices: true, decodeEntities: true });
  const stack:{node:ReturnType<typeof parseDocument>|ReturnType<typeof parseDocument>['children'][number];depth:number}[]=[{node:doc,depth:0}];let count=0;while(stack.length){const {node,depth}=stack.pop()!;if(++count>50000||depth>100)editorError('DOCUMENT_COMPLEXITY_LIMIT','Document node count or nesting exceeds the supported limit');for(const child of ('children'in node?node.children:[]))stack.push({node:child,depth:depth+1});}
  return doc;
};
export function visit(node: any, fn: (node: any) => void) { fn(node); for (const child of node.children || []) visit(child, fn); }
export function visible(node: any): string { return node.type === 'text' ? node.data : node.name === 'br' ? '\n' : (node.children || []).map(visible).join(''); }
export function tagEnd(html: string, start: number) {
  let quote = '';
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (quote) { if (c === quote) quote = ''; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i + 1;
  }
  throw new Error('Unclosed HTML tag');
}
export function range(html: string, node: any) {
  const start = node.startIndex, end = node.endIndex + 1;
  if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) throw new Error('Missing source positions');
  const raw = html.slice(start, end);
  const closing = raw.match(new RegExp(`</${node.name}\\s*>$`, 'i'));
  if (!closing) throw new Error('Implicit or malformed block closing tag');
  const openEnd = tagEnd(html, start);
  return { start, end, raw, open: html.slice(start, openEnd), inner: html.slice(openEnd, end - closing[0].length), closing: closing[0] };
}
function editable(node: any) {
  if (!node.attribs?.['data-block-id']) return 'Missing stable block ID';
  if (node.parent?.type !== 'root'&&!['li','td','th','blockquote'].includes(node.parent?.name)) return 'Block container does not support formatting';
  for(let p=node.parent;p&&p.type!=='root';p=p.parent)if(p.attribs?.['data-hidden']==='true'||p.attribs?.['data-collapsed']==='true')return 'Hidden/collapsed blocks require manual review';
  if (node.attribs['data-hidden'] === 'true' || node.attribs['data-collapsed'] === 'true') return 'Hidden/collapsed blocks require manual review';
  let media = false;
  visit(node, n => { if (n !== node && (['img', 'video', 'audio', 'iframe', 'object', 'embed', 'table', 'pre'].includes(n.name) || n.attribs?.['data-hash'])) media = true; });
  return media ? 'Media-containing block requires manual review' : undefined;
}
function cssParts(style: string) {
  const parts: string[] = []; let start = 0, quote = '', depth = 0;
  for (let i = 0; i < style.length; i++) {
    const c = style[i];
    if (c === '\\') throw new Error('Escaped CSS requires manual review');
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') { if (--depth < 0) throw new Error('Malformed CSS'); }
    else if (c === ';' && depth === 0) { parts.push(style.slice(start, i)); start = i + 1; }
  }
  if (depth || quote || /\/\*/.test(style)) throw new Error('Complex CSS requires manual review');
  parts.push(style.slice(start)); return parts;
}
function alignment(node: any) {
  return cssParts(node.attribs?.style || '').filter(s => /^\s*text-align\s*:/i.test(s)).pop()?.split(':').slice(1).join(':').trim() || 'left';
}
export function setAttr(open: string, name: string, value: string | null) {
  const tag = open.match(/^<[^\s/>]+/)![0];
  const attrs = open.slice(tag.length, -1);
  const regex = /([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g;
  const matches = [...attrs.matchAll(regex)].filter(m => m[1].toLowerCase() === name);
  if (matches.length > 1) throw new Error('Duplicate target attribute');
  if (matches.length) {
    const match = matches[0], originalAt = tag.length + match.index!;
    let at = originalAt;
    if (value === null) while (at > tag.length && /\s/.test(open[at - 1])) at--;
    return open.slice(0, at) + (value === null ? '' : `${name}="${encode(value)}"`) + open.slice(originalAt + match[0].length);
  }
  const close=open.endsWith('/>')?'/>' : '>';
  return value === null ? open : open.slice(0, -close.length) + ` ${name}="${encode(value)}"`+close;
}
export function isProtected(n:any) {return PROTECTED.has(n.name) || !!n.attribs?.['data-hash'] || !!n.attribs?.['data-attachment'] || /(?:^|\s)math-(?:node|block|inline)(?:\s|$)/.test(n.attribs?.class || '');}
export function protectedMarkup(html: string): string[] {
  const result: string[] = [];
  function walk(n: any) {
    if (isProtected(n)) {
      result.push(html.slice(n.startIndex, n.endIndex + 1)); return;
    }
    for (const child of n.children || []) walk(child);
  }
  walk(documentOf(html)); return result;
}
export function assertProtectedUnchanged(before: string, after: string) {
  if (JSON.stringify(protectedMarkup(before)) !== JSON.stringify(protectedMarkup(after))) throw new Error('Rich-text edit would change protected media, links, tables or code');
}
// Mask only explicitly edited paragraph/heading ranges; preserve each target's media too.
function assertFormattingProtected(before:string,after:string,ids:string[]){
 const old=blockIndex(before).nodes,newer=blockIndex(after).nodes,oldById=new Map(old.map(n=>[n.blockId,n])),newById=new Map(newer.map(n=>[n.blockId,n]));
 const masked=(html:string,nodes:any[])=>{
  const patches:any[]=[];
  const byId=new Map(nodes.map(n=>[n.blockId,n]));
  for(const id of ids){const a=oldById.get(id),b=newById.get(id);if(!a)continue;
   assertProtectedUnchanged(range(before,a.node).raw,b?range(after,b.node).raw:'');
   const n=byId.get(id);if(n){const r=range(html,n.node);patches.push({...r,replacement:b?`<p data-editor-mask="${encode(id)}"></p>`:''});}
  }
  let result=html;for(const p of patches.sort((a,b)=>b.start-a.start))result=result.slice(0,p.start)+p.replacement+result.slice(p.end);return result;
 };
 assertProtectedUnchanged(masked(before,old),masked(after,newer));
}
// Synthetic IDs are read-only source locators bound by the note fingerprint; no read writes IDs.
export function blockIndex(html:string) {
 const doc=documentOf(html), counts=new Map<string,number>(), nodes:any[]=[];
 visit(doc,n=>{const id=n.attribs?.['data-block-id'];if(id)counts.set(id,(counts.get(id)||0)+1);});
 const structural=new Set(['p','h1','h2','h3','h4','h5','h6','img','table','tr','td','th','ul','ol','li','blockquote','pre','hr','a','audio','video','iframe','object','embed']);
 visit(doc,n=>{if(!structural.has(n.name)&&!n.attribs?.['data-block-id']&&!/(?:^|\s)math-(?:block|inline|node)(?:\s|$)/.test(n.attribs?.class||''))return;
  const native=n.attribs?.['data-block-id'];
  const blockId=native&&native.length<=200&&counts.get(native)===1&&!native.startsWith('@source:')?native:'@source:'+createHash('sha256').update(html.slice(n.startIndex,n.endIndex+1)).digest('hex').slice(0,20)+':'+nodes.length;
  nodes.push({node:n,blockId,nativeBlockId:native||null,order:nodes.length});
 });return {doc,nodes};
}
export function inspectBlocks(html: string) {
 const {nodes}=blockIndex(html),byNode=new Map(nodes.map(n=>[n.node,n]));
 return nodes.map(({node:n,blockId,nativeBlockId,order})=>{
  let reason=BLOCK.test(n.name)?editable(n):'Use the structural block operation or inspect the restriction';
  if(blockId!==nativeBlockId&&BLOCK.test(n.name))reason='Legacy source locator: use structural block operations';
  let align='unknown';try{align=alignment(n);if(BLOCK.test(n.name))range(html,n);}catch{reason='Malformed block or complex style';}
  const text=visible(n),top=n.parent?.type==='root',image=n.name==='img',ordinaryParent=top||['li','td','th','blockquote'].includes(n.parent?.name),simple=BLOCK.test(n.name)&&ordinaryParent,formula=/(?:^|\s)math-(?:block|inline|node)(?:\s|$)/.test(n.attribs?.class||'');
  let hidden=false;for(let p=n;p&&p.type!=='root';p=p.parent)if(p.attribs?.['data-hidden']==='true'||p.attribs?.['data-collapsed']==='true')hidden=true;
  const inlineImage=image&&BLOCK.test(n.parent?.name)&&(n.parent.parent?.type==='root'||['li','td','th','blockquote'].includes(n.parent.parent?.name));
  const container=ordinaryParent&&(['ul','ol','table','blockquote','pre','hr'].includes(n.name)||formula&&n.name==='div');
  const structural=(simple||container||(image&&(ordinaryParent||inlineImage)))&&!hidden;
  let parent:any,depth=0;for(let p=n.parent;p;p=p.parent){const entry=byNode.get(p);if(entry){if(!parent)parent=entry;depth++;}}
  return {blockId,nativeBlockId,order,parentBlockId:parent?.blockId||null,depth,type:n.name,
   kind:image?'image':/(?:^|\s)math-(?:block|inline|node)(?:\s|$)/.test(n.attribs?.class||'')?'formula':/^h[1-6]$/.test(n.name)?'heading':n.name==='p'?'paragraph':n.name,
   text:text.slice(0,4000),textTruncated:text.length>4000,tex:/(?:^|\s)math-(?:block|inline|node)(?:\s|$)/.test(n.attribs?.class||'')?text:null,
   href:n.name==='a'?n.attribs?.href||null:undefined,tableCell:['td','th'].includes(n.name)?{colspan:Number(n.attribs?.colspan||1),rowspan:Number(n.attribs?.rowspan||1)}:undefined,
   imageRef:image?{hash:n.attribs?.['data-hash']||null}:undefined,
   alignment:align,paragraphSpacing:n.name==='p'?n.attribs['data-spacing']||'double':null,
   editable:!reason,reason,capabilities:{format:!reason,delete:structural,replace:structural,move:structural&&(ordinaryParent||image&&inlineImage),insertAdjacent:ordinaryParent&&!hidden,imageToText:structural&&image,formulaUpdate:formula&&!hidden,linkUpdate:n.name==='a'&&!hidden,listItemInsert:['ul','ol'].includes(n.name)&&!/checklist|outline/.test(n.attribs?.class||'')&&!hidden,listItemUpdate:n.name==='li'&&['ul','ol'].includes(n.parent?.name)&&!/checklist|outline/.test(n.parent?.attribs?.class||'')&&!hidden,listItemDelete:n.name==='li'&&['ul','ol'].includes(n.parent?.name)&&!/checklist|outline/.test(n.parent?.attribs?.class||'')&&!hidden,listItemMove:n.name==='li'&&['ul','ol'].includes(n.parent?.name)&&!/checklist|outline/.test(n.parent?.attribs?.class||'')&&!hidden,tableCellUpdate:['td','th'].includes(n.name)&&!hidden},
   restrictionCode:hidden?'BLOCK_HIDDEN':!structural&&!['a','li','td','th'].includes(n.name)&&!formula?'BLOCK_CONTAINER_UNSUPPORTED':null,
   inlineTextEdits:!reason?'unique match across inline marks; replacement inherits start formatting unless plain is explicit; protected boundaries refused':null,
   whitespaceCleanup:!reason?'retain inline tags; refuse protected links/code/formula':null,canSplitLines:!reason&&n.children.every((c:any)=>c.type==='text'||c.name==='br')};
 });
}
export function isAncestor(parent:any,node:any){for(let p=node.parent;p;p=p.parent)if(p===parent)return true;return false;}
function editInlineText(inner: string, edits: {find:string;replace:string;format?:'inherit-start'|'plain'}[] = [], normalize = false) {
 let result=inner;
 for(const edit of edits){
  const doc=documentOf(result),text=visible(doc),at=text.indexOf(edit.find);
  if(at<0||text.indexOf(edit.find,at+1)!==-1)editorError('BLOCK_TEXT_MATCH_COUNT','Text edit requires exactly one literal match within the block');
  const spans:any[]=[];let cursor=0;
  visit(doc,n=>{if(n.type==='text'||n.name==='br'){const size=n.name==='br'?1:n.data.length;spans.push({n,start:cursor,end:cursor+size});cursor+=size;}});
  const end=at+edit.find.length,selected=spans.filter(s=>s.start<end&&s.end>at);
  if(selected.some(s=>s.n.name==='br'))editorError('INLINE_EDIT_CROSSES_BREAK','Text edit crosses an explicit line break; use block replacement');
  for(const {n} of selected)for(let p=n.parent;p&&p.type!=='root';p=p.parent)if(isProtected(p))editorError('INLINE_EDIT_TARGET_PROTECTED','Text edit target is protected media, link or code');
  // Reject zero-text protected nodes inside the selected source interval as well.
  const first=selected[0],last=selected.at(-1);if(!first||!last)editorError('BLOCK_TEXT_MATCH_COUNT','Text edit requires exactly one literal match within the block');
  visit(doc,n=>{if(isProtected(n)&&n.startIndex>=first.n.startIndex&&n.endIndex<=last.n.endIndex)editorError('INLINE_EDIT_TARGET_PROTECTED','Text edit target is protected media, link or code');});
  let replacement=encode(edit.replace);
  if(edit.format==='plain'){
   // Close only known presentational wrappers around the insertion, then reopen them.
   const parents:any[]=[];for(let p=first.n.parent;p&&p.type!=='root';p=p.parent){if(!['span','strong','b','em','i','u','s','strike','sub','sup','mark'].includes(p.name))editorError('INLINE_STYLE_UNSUPPORTED','Plain replacement crosses an unsupported inline wrapper');if(Object.keys(p.attribs||{}).some(k=>!['style','class'].includes(k)))editorError('INLINE_STYLE_UNSUPPORTED','Plain replacement cannot split a wrapper with semantic attributes');parents.push(p);}
   replacement=parents.map(p=>`</${p.name}>`).join('')+replacement+parents.reverse().map(p=>result.slice(p.startIndex,tagEnd(result,p.startIndex))).join('');
  }
  for(const span of [...selected].reverse()){
   const n=span.n,localStart=Math.max(0,at-span.start),localEnd=Math.min(n.data.length,end-span.start);
   const value=encode(n.data.slice(0,localStart))+(span===first?replacement:'')+encode(n.data.slice(localEnd));
   result=result.slice(0,n.startIndex)+value+result.slice(n.endIndex+1);
  }
 }
  if(normalize){
    const doc=documentOf(result),texts:any[]=[],values=new Map<any,string>();let pending:any=null,started=false;
    visit(doc,n=>{
      if(n.name==='br'){pending=null;started=false;}
      if(n.type!=='text')return;
      for(let p=n.parent;p&&p.type!=='root';p=p.parent)if(isProtected(p))throw new Error('Whitespace cleanup target is protected media, link or code');
      texts.push(n);values.set(n,'');
      for(const c of n.data){if(/[ \t\u00a0]/.test(c)){if(started&&!pending)pending=n;continue;}
       if(pending){values.set(pending,values.get(pending)+' ');pending=null;}
       values.set(n,values.get(n)+c);started=true;
      }
    });
    for(const n of texts.reverse())if(values.get(n)!==n.data)result=result.slice(0,n.startIndex)+encode(values.get(n)!)+result.slice(n.endIndex+1);
  }
  return result;
}

function emptyFormattingBlock(node:any):boolean {
 if(node.type==='text')return !node.data.trim();
 if(node.type!=='tag')return false;
 if(node.name==='br')return true;
 if(isProtected(node)||!['p','h1','h2','h3','h4','h5','h6','span','strong','b','em','i','u','s','strike','sub','sup','mark'].includes(node.name))return false;
 if(!BLOCK.test(node.name)&&Object.keys(node.attribs||{}).some(k=>k!=='style'))return false;
 if(node.attribs?.style&&cssParts(node.attribs.style).some(s=>s.trim()&&!/^\s*(font-(family|size|style|weight)|color|background-color|text-decoration|letter-spacing|line-height)\s*:/i.test(s)))return false;
 return node.children.every(emptyFormattingBlock);
}

export function formatRichText(html: string, operations: FormatOperation[]) {
  const ops = z.array(formatOperationSchema).min(1).max(1000).parse(operations);
  if (new Set(ops.map(o => o.blockId)).size !== ops.length) throw new Error('Combine edits for each block into one operation');
  const nodes = new Map<string, any[]>();
  visit(documentOf(html), n => { const id = n.attribs?.['data-block-id']; if (id) nodes.set(id, [...(nodes.get(id) || []), n]); });
  const patches: { start: number; end: number; replacement: string }[] = [];
  const summaries: any[] = [];
  const appendices = new Map<string, string[]>();
  for (const [operationIndex, op] of ops.entries()) {
   try {
    const candidates = nodes.get(op.blockId) || [];
    if (candidates.length !== 1 || !BLOCK.test(candidates[0].name)) throw new Error('Block missing or ambiguous');
    const node = candidates[0];
    const refusal = editable(node); if (refusal) throw new Error(refusal);
    const source = range(html, node);
    const type = op.headingLevel === undefined ? node.name : op.headingLevel === 0 ? 'p' : `h${op.headingLevel}`;
    if (op.paragraphSpacing && type !== 'p') throw new Error('Paragraph spacing applies only to paragraphs, not headings');
    let open = source.open.replace(/^<[^\s/>]+/, `<${type}`);
    if (type !== node.name) {
      open = setAttr(open, 'data-collapsed', type === 'p' ? null : 'false');
      open = setAttr(open, 'data-spacing', type === 'p' ? op.paragraphSpacing || 'double' : null);
    }
    if (op.paragraphSpacing) open = setAttr(open, 'data-spacing', op.paragraphSpacing);
    if (op.alignment) {
      const style = cssParts(node.attribs.style || '').filter(s => s.trim() && !/^\s*text-align\s*:/i.test(s)).join(';');
      open = setAttr(open, 'style', `${style ? style + ';' : ''}text-align: ${op.alignment};`);
    }
    if (op.direction) {
      open = setAttr(open, 'dir', 'ltr');
      const style = cssParts(node.attribs.style || '').filter(s => s.trim() && !/^\s*(direction|unicode-bidi|text-align)\s*:/i.test(s)).join(';');
      open = setAttr(open, 'style', `${style ? style + ';' : ''}text-align: ${op.alignment || alignment(node)};`);
    }
    const fontOnly = (n: any): boolean => n.type === 'text' || n.name === 'br' || (n.name === 'span' && Object.keys(n.attribs || {}).every(k => k === 'style') && cssParts(n.attribs.style || '').every(s => !s.trim() || /^\s*font-family\s*:/i.test(s)) && n.children.every(fontOnly));
    if (op.flattenFontSpans && !node.children.every(fontOnly)) throw new Error('Only font-family spans may be flattened');
    const plain = node.children.every((c: any) => c.type === 'text' || c.name === 'br') || (!!op.flattenFontSpans && node.children.every(fontOnly));
    let text = visible(node).replace(/\n/g, '');
    if (op.annotations && !plain) throw new Error('Cleanup requires plain text; inline marks must be preserved');
    if (op.textEdits && plain && !node.children.some((c:any)=>c.name==='br')) {
      for (const edit of op.textEdits) {
        if (text.indexOf(edit.find)<0 || text.indexOf(edit.find,text.indexOf(edit.find)+1)!==-1) throw new Error('Text edit requires exactly one literal match within the block');
        text = text.replace(edit.find, () => edit.replace);
      }
    }
    if (op.annotations) {
      for (const fragment of op.annotations.fragments) {
        if (text.split(fragment).length !== 2) throw new Error('Annotation requires exactly one literal match');
        text = text.replace(fragment, '');
      }
      const target = nodes.get(op.annotations.afterBlockId) || [];
      if (target.length !== 1 || !BLOCK.test(target[0].name) || editable(target[0])) throw new Error('Annotation destination unavailable');
      appendices.set(op.annotations.afterBlockId, [...(appendices.get(op.annotations.afterBlockId) || []), ...op.annotations.fragments]);
    }
    if (op.normalizeWhitespace) text = text.replace(/[ \t\u00a0]+/g, ' ').trim();
    if(plain&&node.children.some((c:any)=>c.name==='br')&&op.textEdits&&(op.annotations||op.lines||op.flattenFontSpans))editorError('INLINE_EDIT_COMBINATION_UNSUPPORTED','Text edits across explicit breaks cannot combine with flattening, annotations or line splitting');
    const inline = (!plain || (op.textEdits&&node.children.some((c:any)=>c.name==='br'))) && (op.textEdits || op.normalizeWhitespace) ? editInlineText(source.inner,op.textEdits,!!op.normalizeWhitespace) : null;
    let replacement = open + (inline !== null ? inline : ((op.normalizeWhitespace || op.annotations || op.textEdits || op.flattenFontSpans) ? encode(text) : source.inner)) + `</${type}>`;
    if (op.lines) {
      if (!plain) throw new Error('Line splitting requires plain text; inline formatting is preserved by refusing');
      if (op.lines.join('') !== text) throw new Error('Poetry lines must preserve every original character except line breaks');
      if (op.lineMode === 'paragraphs') {
        if (type !== 'p') throw new Error('Separate poetry paragraphs require paragraph type');
        const first = setAttr(open, 'data-spacing', op.paragraphSpacing || 'single');
        replacement = op.lines.map((line, i) => (i ? setAttr(first, 'data-block-id', randomBytes(12).toString('hex')) : first) + encode(line) + '</p>').join('');
      } else replacement = open + op.lines.map(encode).join('<br/>') + `</${type}>`;
    }
    if (op.removeEmpty) {
      if (!emptyFormattingBlock(node) || Object.keys(op).some(k=>!['blockId','removeEmpty'].includes(k))) editorError('BLOCK_NOT_EMPTY','Only an empty formatting block can be removed');
      replacement = '';
    }
    if (op.dividerAfter) replacement += `<hr data-block-id="${randomBytes(12).toString('hex')}"/>`;
    patches.push({ start: source.start, end: source.end, replacement });
    summaries.push({ blockId: op.blockId, beforeHtml: source.raw, afterHtml: replacement, operation: op });
   } catch(e){if(e instanceof EditorError)throw locateEditorError(e,operationIndex,op.blockId,'format');const known=knownOperationError(e);const wrapped=new EditorError(known?.code||'FORMAT_OPERATION_REFUSED',known?.message||'Formatting operation could not preserve the requested block',{operationIndex,blockId:op.blockId,opType:'format'});wrapped.cause=e;throw wrapped;}
  }
  for (const [id, fragments] of appendices) {
    const source = range(html, nodes.get(id)![0]);
    const extra = `<h3 data-block-id="${randomBytes(12).toString('hex')}" data-collapsed="false">Original annotations</h3>` + fragments.map(t => `<p data-block-id="${randomBytes(12).toString('hex')}" data-spacing="single">${encode(t)}</p>`).join('');
    const patch = patches.find(p => p.start === source.start);
    if (patch) {
      if (!patch.replacement) throw new Error('Cannot remove annotation destination');
      const hrAt = patch.replacement.indexOf('<hr ');
      patch.replacement = hrAt < 0 ? patch.replacement + extra : patch.replacement.slice(0, hrAt) + extra + patch.replacement.slice(hrAt);
      summaries.find(s => s.blockId === id).afterHtml = patch.replacement;
    } else {
      patches.push({ start: source.start, end: source.end, replacement: source.raw + extra });
      summaries.push({ blockId: id, beforeHtml: source.raw, afterHtml: source.raw + extra, movedAnnotations: fragments });
    }
  }
  patches.sort((a, b) => b.start - a.start);
  let previousStart = html.length; let body = html;
  for (const p of patches) {
    if (p.end > previousStart) throw new Error('Overlapping rich-text edits');
    body = body.slice(0, p.start) + p.replacement + body.slice(p.end); previousStart = p.start;
  }
  assertFormattingProtected(html,body,ops.map(o=>o.blockId));
  return { body, summaries };
}

// Move complete, byte-preserved sections; retain the existing boundary separators.
export function reorderSections(html: string, order: string[]) {
  const doc = documentOf(html);
  const headings = doc.children.filter((n: any) => n.name === 'h2');
  const ids = headings.map((n: any) => n.attribs?.['data-block-id']);
  if (ids.some((id: any) => !id) || new Set(ids).size !== ids.length || order.length !== ids.length || new Set(order).size !== order.length || order.some(id => !ids.includes(id))) throw new Error('Section order must contain every unique top-level H2 exactly once');
  const prefix = html.slice(0, headings[0].startIndex);
  if (prefix.trim()) throw new Error('Unclassified document prefix requires manual review');
  const sections = new Map<string, string>(); const separators: string[] = [];
  headings.forEach((n: any, i: number) => {
    const chunk = html.slice(n.startIndex, i + 1 < headings.length ? headings[i + 1].startIndex : html.length);
    const boundary = chunk.match(/\s*<hr\b[^>]*>\s*$/i);
    if (i < headings.length - 1 && !boundary) throw new Error('Missing section separator');
    if (i === headings.length - 1 && boundary) throw new Error('Unexpected final separator');
    sections.set(ids[i], boundary ? chunk.slice(0, -boundary[0].length) : chunk);
    if (boundary) separators.push(boundary[0]);
  });
  const body = prefix + order.map((id, i) => sections.get(id)! + (separators[i] || '')).join('');
  // Refuse reorder when it changes the ordered protected-media/link inventory.
  assertProtectedUnchanged(html, body);
  return { body, beforeOrder: ids, afterOrder: order };
}
