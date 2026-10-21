import test from 'node:test';
import assert from 'node:assert/strict';
import {portableSchema,portableTool} from '../scripts/private-tool-contract.mjs';
test('portable contract removes only JS Unicode patterns without mutating upstream schema',()=>{
 const source={type:'object',properties:{font:{type:'string',pattern:'^[\\p{L} ]+$',maxLength:100},id:{type:'string',pattern:'^[a-f0-9]{24}$'}},required:['font'],additionalProperties:false};
 const result=portableSchema(source);assert.equal(result.properties.font.pattern,undefined);assert.equal(result.properties.font.maxLength,100);assert.equal(result.properties.id.pattern,source.properties.id.pattern);assert.equal(result.additionalProperties,false);assert.equal(source.properties.font.pattern,'^[\\p{L} ]+$');
 const tool=portableTool({name:'notes_preview',description:'x'.repeat(3000),inputSchema:source});assert(tool.description.length<1024);assert(tool.description.includes('fingerprint'));assert(tool.description.includes('blockEdits'));assert.equal(tool.inputSchema.properties.font.pattern,undefined);
});
