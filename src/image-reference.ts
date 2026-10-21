// Native Notesnook image hashes only: no text matches or arbitrary URL fetching.
export function contentImageHashes(content:any):string[]{
 if(content?.type!=='tiptap'||typeof content.data!=='string')return [];
 const doc=new DOMParser().parseFromString(content.data,'text/html');
 return [...new Set([...doc.querySelectorAll('img[data-hash]')].map(e=>e.getAttribute('data-hash')||'').filter(h=>/^[a-f0-9]{16,128}$/i.test(h)))];
}
