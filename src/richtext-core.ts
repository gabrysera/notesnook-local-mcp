import {getContentFromData} from './official-core.js';
import { assertProtectedUnchanged } from './richtext.js';

export async function preflightRichText(before: string, planned: string, attachmentRefs: { hash: string }[] = [], internalLinkIds: string[] = [], structural = false) {
  const content = await getContentFromData('tiptap', planned);
  let imports = false;
  const result = await content.postProcess(async () => { imports = true; throw new Error('Attachment import not allowed'); });
  if (imports) throw new Error('Formatting would trigger attachment import');
  if ((!structural && attachmentRefs.some(a => !result.hashes.includes(a.hash))) || internalLinkIds.some(id => !result.internalLinks.some((link: any) => link.id === id))) throw new Error('Formatting would unlink existing attachment or note relations');
  assertProtectedUnchanged(structural ? planned : before, result.data);
  if (result.data !== planned) throw new Error('Official core would rewrite additional markup; formatting refused');
  return result.data as string;
}
