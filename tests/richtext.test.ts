import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatRichText, inspectBlocks, protectedMarkup } from '../src/richtext.js';
const poem = '<p data-block-id="poem" data-spacing="double">床前明月光，疑是地上霜。</p>';
const protectedTail = '<p data-block-id="link"><a href="https://example.org/?a=1&amp;b=2">链接</a></p><img data-block-id="img" data-hash="image-hash"/><table data-block-id="table"><tr><td><p data-block-id="cell">表格</p></td></tr></table><pre data-block-id="code"><code>const x = 1;</code></pre>';
test('headings/alignment preserve inline marks and all untargeted markup exactly', () => {
  const html = '<p data-block-id="title" data-spacing="double" style="color: rgb(1, 2, 3);">诗歌<strong>标题</strong></p>' + protectedTail;
  const result = formatRichText(html, [{ blockId: 'title', headingLevel: 2, alignment: 'center' }]);
  assert(result.body.startsWith('<h2 '));
  assert(result.body.includes('color: rgb(1, 2, 3);text-align: center;'));
  assert(result.body.includes('诗歌<strong>标题</strong></h2>'));
  assert(result.body.endsWith(protectedTail));
  assert.deepEqual(protectedMarkup(result.body), protectedMarkup(html));
});
test('native paragraph spacing and explicit poetry breaks preserve all text', () => {
  const { body } = formatRichText(poem, [{ blockId: 'poem', alignment: 'right', paragraphSpacing: 'single', lines: ['床前明月光，', '疑是地上霜。'] }]);
  assert(body.includes('data-spacing="single"'));
  assert(body.includes('床前明月光，<br/>疑是地上霜。'));
  assert.equal(inspectBlocks(body)[0].text, '床前明月光，\n疑是地上霜。');
});
test('separate poetry paragraphs keep first ID and generate unique IDs', () => {
  const { body } = formatRichText(poem, [{ blockId: 'poem', lines: ['床前明月光，', '', '疑是地上霜。'], lineMode: 'paragraphs' }]);
  const blocks = inspectBlocks(body);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].blockId, 'poem');
  assert.equal(new Set(blocks.map(b => b.blockId)).size, 3);
  assert(blocks.every(b => b.paragraphSpacing === 'single'));
});
test('inspector permits nested table text while refusing media formatting and collapsed headings', () => {
  const blocks = inspectBlocks('<p data-block-id="media"><img data-hash="h"/></p><h2 data-block-id="collapsed" data-collapsed="true">Hidden</h2>' + protectedTail);
  for (const id of ['media', 'collapsed']) assert.equal(blocks.find(b => b.blockId === id).editable, false);
});
test('ambiguous IDs, character changes, unsafe styles and unsupported line splitting fail closed', () => {
  assert.throws(() => formatRichText(poem + poem, [{ blockId: 'poem', headingLevel: 1 }]));
  assert.throws(() => formatRichText(poem, [{ blockId: 'poem', lines: ['偷偷删字'] }]));
  assert.throws(() => formatRichText('<p data-block-id="x"><strong>原文</strong></p>', [{ blockId: 'x', lines: ['原', '文'] }]));
  assert.throws(() => formatRichText('<p data-block-id="x" style="color: red;/* uncertain */">原文</p>', [{ blockId: 'x', alignment: 'left' }]));
  assert.throws(() => formatRichText(poem, [{ blockId: 'poem', headingLevel: 2, paragraphSpacing: 'single' }]));
  assert.throws(() => formatRichText(poem, [{ blockId: 'poem', alignment: 'left' }, { blockId: 'poem', alignment: 'right' }]));
});
test('literal special characters are encoded when split into poetry lines', () => {
  const html = '<p data-block-id="entities">甲&amp;乙&lt;丙</p>';
  const { body } = formatRichText(html, [{ blockId: 'entities', lines: ['甲&乙', '<丙'] }]);
  assert(body.includes('甲&amp;乙<br/>&lt;丙'));
});
test('cleanup moves exact annotations, trims whitespace, removes only empty blocks and fixes direction', () => {
  const html = '<p data-block-id="x" dir="rtl" style="direction: rtl;">  诗句。（注释）  </p><p data-block-id="end">结尾。</p><p data-block-id="empty"> </p>';
  const result = formatRichText(html, [{ blockId:'x', direction:'ltr', alignment:'left', normalizeWhitespace:true, annotations:{fragments:['（注释）'],afterBlockId:'end'} }, {blockId:'end',dividerAfter:true}, {blockId:'empty',removeEmpty:true}]);
  assert(result.body.includes('dir="ltr"'));
  assert(!result.body.includes('direction: rtl'));
  assert(result.body.includes('>诗句。</p>'));
  assert(result.body.indexOf('Original annotations') > result.body.indexOf('结尾。'));
  assert(result.body.indexOf('（注释）') < result.body.indexOf('<hr '));
  assert(!result.body.includes('data-block-id="empty"'));
  assert.throws(()=>formatRichText(html,[{blockId:'x',removeEmpty:true}]));
  assert.throws(()=>formatRichText(html,[{blockId:'x',annotations:{fragments:['不存在'],afterBlockId:'end'}}]));
  assert.throws(()=>formatRichText(protectedTail,[{blockId:'link',normalizeWhitespace:true}]));
});
test('cleanup output is accepted unchanged by the official content processor', async () => {
  await import('../src/core.js');
  const { preflightRichText } = await import('../src/richtext-core.js');
  const html = '<p data-block-id="x" dir="rtl">诗句。（注释）</p><p data-block-id="end">结尾。</p>';
  const result = formatRichText(html,[{blockId:'x',direction:'ltr',annotations:{fragments:['（注释）'],afterBlockId:'end'}},{blockId:'end',dividerAfter:true}]);
  assert.equal(await preflightRichText(html,result.body),result.body);
});
test('complete section reordering retains all bytes inside sections and boundary separators', async () => {
  const { reorderSections, richTextSchema } = await import('../src/richtext.js');
  const a = '<h2 data-block-id="a">甲篇</h2><p data-block-id="ap"><strong>原文</strong></p>';
  const b = '<h2 data-block-id="b">乙篇</h2><p data-block-id="bp">正文</p><h3 data-block-id="notes">Original annotations</h3><p data-block-id="np">注释</p>';
  const html = a + '<hr>' + b;
  assert.equal(reorderSections(html,['b','a']).body,b+'<hr>'+a);
  assert.throws(()=>reorderSections(html,['a','a']));
  assert.throws(()=>reorderSections(html,['a']));
  assert.throws(()=>reorderSections(html,['a','x']));
  assert.throws(()=>reorderSections(a+b,['b','a']));
  assert.equal(richTextSchema.parse({expectedFingerprint:'a'.repeat(64),sectionOrder:['b','a']}).operations.length,0);
});
test('explicit literal text edits and font-only cleanup preserve other marks by refusing', () => {
  const html='<p data-block-id="x"><span style="font-family: SimSun">　夏</span><span style="font-family: Segoe UI Symbol">□</span><span style="font-family: SimSun">对韶咸。</span></p>';
  const result=formatRichText(html,[{blockId:'x',flattenFontSpans:true,normalizeWhitespace:true,textEdits:[{find:'夏□',replace:'夏濩'}],lines:['夏濩对韶咸。']}]);
  assert(result.body.includes('>夏濩对韶咸。</p>'));
  assert(!result.body.includes('<span'));
  assert.throws(()=>formatRichText('<p data-block-id="x"><strong>文字</strong></p>',[{blockId:'x',flattenFontSpans:true}]));
  assert.throws(()=>formatRichText('<p data-block-id="x"><span style="color:red">文字</span></p>',[{blockId:'x',flattenFontSpans:true}]));
  assert.throws(()=>formatRichText(html,[{blockId:'x',flattenFontSpans:true,textEdits:[{find:'不存在',replace:'新字'}]}]));
});
