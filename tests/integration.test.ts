import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { openCore } from '../src/core.js';
import { Bridge } from '../src/bridge.js';
import { makeMcp } from '../src/mcp.js';
import { protectedMarkup } from '../src/richtext.js';

test('official core + bridge + local MCP, isolated offline data only', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nn-bridge-integration-'));
  const core = await openCore('integration passphrase 2026', dir);
  const bridge = new Bridge(core, true);
  const db = core.db;
  let server: ReturnType<typeof makeMcp> | undefined, client: Client | undefined;
  try {
    await core.storage.write('unlock-regression', 'dummy-test-only');
    const encryptedBefore = await readFile(path.join(dir, 'storage.enc'));
    // Another owner takes precedence over attempting to read encrypted state.
    await assert.rejects(openCore('different incorrect test passphrase', dir), /Profile is already open/);
    assert.deepEqual(await readFile(path.join(dir, 'storage.enc')), encryptedBefore);
    const book = await db.notebooks.add({ title: 'Isolated acceptance' });
    await core.storage.write('bridge-config', { testOnly: true, notebookIds: [book], loginSyncPassedAt: Date.now() });
    const id = await db.notes.add({ title: 'Original', content: { type: 'tiptap', data: '<p>Hello <strong>world</strong></p>' } });
    await db.notes.addToNotebook(book, id);
    const locked = await db.notes.add({ title: 'Locked secret', content: { type: 'tiptap', data: '<p>private</p>' } });
    await (db.content.collection as any).update([(await db.notes.note(locked)).contentId], { locked: true, data: { format: 'base64', data: 'isolated-test-cipher' } });
    const local = await db.notes.add({ title: 'Local secret', localOnly: true });
    const outside = await db.notes.add({ title: 'Outside' });
    await db.notes.addToNotebook(book, locked, local);
    assert.deepEqual((await bridge.search()).map(n => n.id), [id]);
    await assert.rejects(bridge.read(locked));
    await assert.rejects(bridge.read(local));
    await assert.rejects(bridge.read(outside));
    await assert.rejects(openCore('integration passphrase 2026', dir));
    const original = await bridge.read(id);
    const book2 = await db.notebooks.add({ title: 'Second isolated test notebook' });
    await core.storage.write('bridge-config', { testOnly: true, notebookIds: [book, book2], loginSyncPassedAt: Date.now() });
    const move = await bridge.preview([{ id, notebookIds: [book2] }]);
    assert.equal((await bridge.apply(move.planId, true)).results[0].status, 'saved-locally');
    assert.deepEqual((await bridge.read(id)).books.map((b: any) => b.id), [book2]);
    const moveRestore = await bridge.recoveryPreview(move.planId);
    await bridge.apply(moveRestore.planId, true);
    assert.deepEqual((await bridge.read(id)).books.map((b: any) => b.id), [book]);
    const preview = await bridge.preview([{ id, title: 'Renamed', tags: [' test-tag ', 'test-tag'], archived: true }]);
    assert.deepEqual(preview.changes[0].after.tags, ['test-tag']);
    assert.equal((await db.notes.note(id)).title, 'Original');
    await assert.rejects(bridge.apply(preview.planId, false));
    const applied = await bridge.apply(preview.planId, true);
    assert.equal(applied.results[0].status, 'saved-locally');
    assert.equal((await bridge.read(id)).content.data, original.content.data);
    assert.equal((await bridge.read(id)).tags[0].title, 'test-tag');
    await assert.rejects(bridge.apply(preview.planId, true));
    const restore = await bridge.recoveryPreview(preview.planId);
    assert.equal((await bridge.apply(restore.planId, true)).results[0].status, 'saved-locally');
    assert.equal((await bridge.read(id)).note.title, 'Original');
    assert.equal((await bridge.read(id)).tags.length, 0);
    const second = await db.notes.add({ title: 'Second batch note' });
    await db.notes.addToNotebook(book, second);
    const stale = await bridge.preview([{ id, title: 'Stale overwrite' }, { id: second, title: 'Unchanged note applied' }]);
    await db.notes.add({ id, title: 'Concurrent local edit' });
    const partial = await bridge.apply(stale.planId, true);
    assert.equal(partial.results[0].status, 'skipped-changed');
    assert.equal(partial.results[1].status, 'saved-locally');
    const body = await bridge.preview([{ id, replaceText: { find: 'Hello', replace: 'Greetings' } }]);
    assert.equal((await bridge.apply(body.planId, true)).results[0].status, 'saved-locally');
    assert((await bridge.read(id)).content.data.includes('<strong>world</strong>'));
    const bodyRestore = await bridge.recoveryPreview(body.planId);
    await bridge.apply(bodyRestore.planId, true);
    assert.equal((await bridge.read(id)).content.data, original.content.data);
    const media = await db.notes.add({ title: 'Media', content: { type: 'tiptap', data: '<p>Hello</p><img data-hash="abc" src="attachment:abc">' } });
    await db.notes.addToNotebook(book, media);
    await assert.rejects(bridge.preview([{ id: media, replaceText: { find: 'Hello', replace: 'Hi' } }]));
    // Exercise native heading/alignment/spacing edits through the official save
    // path, with an existing attachment relation and an untouched table/link.
    // Metadata-only fixture, never a real uploaded file or usable credential.
    await (db.attachments.collection as any).upsert({ id: randomBytes(12).toString('hex'), type: 'attachment', hash: 'rich-image-hash', hashType: 'xxh64', mimeType: 'image/png', filename: 'dummy.png', size: 10, iv: 'dummy', salt: 'dummy', alg: 'xcha-stream', chunkSize: 512, key: JSON.stringify({ cipher: 'dummy', iv: 'dummy', salt: 'dummy' }), dateCreated: Date.now(), dateModified: Date.now() });
    const richId = await db.notes.add({ title: 'Rich isolated fixture', content: { type: 'tiptap', data:
      '<p data-block-id="rt-title" data-spacing="double">诗歌<strong>标题</strong></p>' +
      '<p data-block-id="rt-poem" data-spacing="double">床前明月光，疑是地上霜。</p>' +
      '<img data-block-id="rt-img" data-hash="rich-image-hash"/>' +
      '<p data-block-id="rt-link"><a href="https://example.org">保留链接</a></p>' +
      '<table data-block-id="rt-table"><tr><td><p data-block-id="rt-cell">保留表格</p></td></tr></table>' } });
    await db.notes.addToNotebook(book, richId);
    const richBefore = await bridge.read(richId);
    assert.equal(richBefore.attachmentRefs.length, 1);
    const richBlocks = await bridge.blocks(richId);
    assert.equal(richBlocks.blocks.find((b: any) => b.blockId === 'rt-cell').editable, true);
    await assert.rejects(bridge.preview([{ id: richId, richText: { expectedFingerprint: '0'.repeat(64), operations: [{ blockId: 'rt-title', headingLevel: 1 }] } }]));
    const richPreview = await bridge.preview([{ id: richId, richText: { expectedFingerprint: richBlocks.fingerprint, operations: [
      { blockId: 'rt-title', headingLevel: 2, alignment: 'center' },
      { blockId: 'rt-poem', paragraphSpacing: 'single', lines: ['床前明月光，', '疑是地上霜。'] }
    ] } }]);
    assert.equal((await bridge.read(richId)).content.data, richBefore.content.data);
    assert.equal(richPreview.changes[0].after.formattingPreview.length, 2);
    assert.equal((await bridge.apply(richPreview.planId, true)).results[0].status, 'saved-locally');
    const richAfter = await bridge.read(richId);
    assert(richAfter.content.data.includes('<h2 '));
    assert(richAfter.content.data.includes('床前明月光，<br/>疑是地上霜。'));
    assert.deepEqual(protectedMarkup(richAfter.content.data), protectedMarkup(richBefore.content.data));
    assert.deepEqual(richAfter.attachmentRefs, richBefore.attachmentRefs);
    const richRecovery = await bridge.recoveryPreview(richPreview.planId);
    assert.equal(richRecovery.bodyRestorations[0].body, richBefore.content.data);
    assert.equal((await bridge.apply(richRecovery.planId, true)).results[0].status, 'saved-locally');
    assert.equal((await bridge.read(richId)).content.data, richBefore.content.data);
    assert.deepEqual((await bridge.read(richId)).attachmentRefs, richBefore.attachmentRefs);
    server = makeMcp(bridge);
    client = new Client({ name: 'isolated-acceptance-client', version: '1' });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    assert((await client.listTools()).tools.every(t => (t._meta as any)?.securitySchemes?.[0]?.type === 'noauth'));
    assert.equal((await client.listTools()).tools.length, 19);
    const inspected = await client.callTool({ name: 'notes_blocks', arguments: { id: richId } });
    assert.equal(inspected.isError, undefined);
    const blockInfo = JSON.parse((inspected.content as any)[0].text);
    assert(blockInfo.blocks.some((b: any) => b.blockId === 'rt-title'));
    const mcpFormat = await client.callTool({ name: 'notes_preview', arguments: { changes: [{ id: richId, richText: { expectedFingerprint: blockInfo.fingerprint, operations: [{ blockId: 'rt-title', headingLevel: 3 }] } }] } });
    assert.equal(mcpFormat.isError, undefined);
    const outsideBook = await db.notebooks.add({ title: 'Unauthorized notebook' });
    const notebookList = await client.callTool({ name: 'notes_notebooks', arguments: {} });
    assert.equal(notebookList.isError, undefined);
    const listed = JSON.parse((notebookList.content as any)[0].text);
    assert.deepEqual(listed.map((b: any) => b.id).sort(), [book, book2].sort());
    assert(!listed.some((b: any) => b.id === outsideBook));
    const read = await client.callTool({ name: 'notes_read', arguments: { id } });
    assert.equal(read.isError, undefined);
    const mcpPreview = await client.callTool({ name: 'notes_preview', arguments: { changes: [{ id, title: 'MCP authorized test write' }] } });
    assert.equal(mcpPreview.isError, undefined);
    const planId = JSON.parse((mcpPreview.content as any)[0].text).planId;
    const mcpWrite = await client.callTool({ name: 'notes_apply', arguments: { planId, confirmed: true } });
    assert.equal(mcpWrite.isError, undefined);
    assert.equal((await db.notes.note(id)).title, 'MCP authorized test write');
    assert.equal(JSON.parse((mcpWrite.content as any)[0].text).syncCompleted, false);
    const denied = await client.callTool({ name: 'notes_read', arguments: { id: outside } });
    assert.equal(denied.isError, true);
    await core.storage.write('bridge-config', { testOnly: true, notebookIds: [book, book2], allowUnfiled: true, loginSyncPassedAt: Date.now() });
    const unfiledScope = await client.callTool({ name: 'notes_notebooks', arguments: {} });
    assert(JSON.parse((unfiledScope.content as any)[0].text).some((b: any) => b.unfiled === true && b.id === null));
    const unfiledPreview = await client.callTool({ name: 'notes_preview', arguments: { changes: [{ id, notebookIds: [] }] } });
    assert.equal(unfiledPreview.isError, undefined);
    const unfiledWrite = await client.callTool({ name: 'notes_apply', arguments: { planId: JSON.parse((unfiledPreview.content as any)[0].text).planId, confirmed: true } });
    assert.equal(unfiledWrite.isError, undefined);
    assert.equal(JSON.parse((unfiledWrite.content as any)[0].text).results[0].status, 'saved-locally');
    assert.deepEqual((await bridge.read(id)).books, []);
    assert(!(await readFile(path.join(dir, 'storage.enc'))).includes(Buffer.from('Concurrent local edit')));
  } finally {
    if (client) await client.close();
    if (server) await server.close();
    await core.close();
  }
});


test('wrong passphrase after close preserves encrypted data and releases acquired lock', async () => {
 const dir = await mkdtemp(path.join(tmpdir(), 'nn-unlock-after-close-'));
 const first = await openCore('correct isolated passphrase', dir);
 await first.storage.write('dummy', 'isolated value');
 await first.close();
 const before = await readFile(path.join(dir, 'storage.enc'));
 await assert.rejects(openCore('incorrect isolated passphrase', dir), /Local profile unlock failed/);
 assert.deepEqual(await readFile(path.join(dir, 'storage.enc')), before);
 const reopened = await openCore('correct isolated passphrase', dir);
 try { assert.equal(await reopened.storage.read('dummy'), 'isolated value'); }
 finally { await reopened.close(); }
});
