import { notebookTree } from './notebook-tree.js';
import { checkbox } from '@inquirer/prompts';
const UNFILED = '__bridge_unfiled_scope__';
export async function selectScope(core: any) {
  const notebooks = await notebookTree(core);
  const old = await core.storage.read('bridge-config');
  console.log('Authorizing unfiled notes grants access to all ordinary synced notes outside notebooks, including future notes. This is off by default; select it only if all such notes may be accessed by the bridge.');
  console.log('Notebooks are shown hierarchically. Selecting a parent does not authorize its children; select each child separately.');
  const values = await checkbox<string>({
    message: 'Choose accessible notebooks or unfiled notes (at least one):',
    loop: false,
    choices: [
      { name: 'Unfiled: all ordinary synced notes outside notebooks', value: UNFILED, checked: old?.allowUnfiled === true },
      ...notebooks.map((n: any) => ({ name: `${'  '.repeat(n.depth)}${n.depth ? '└ ' : ''}${n.title}`, value: n.id, checked: old?.notebookIds?.includes(n.id) === true }))
    ],
    validate: values => values.length > 0 || 'Choose at least one access scope'
  });
  await core.storage.write('bridge-config', { notebookIds: values.filter(v => v !== UNFILED), allowUnfiled: values.includes(UNFILED), allowNotebookManagement: old?.allowNotebookManagement === true, testOnly: true, loginSyncPassedAt: Date.now() });
}
