import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {ScopeDraft} from '../src/setup-scope-draft.mjs';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const Draft:typeof ScopeDraft=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/setup-scope-draft.mjs')).href)).ScopeDraft:ScopeDraft;
const view=(patch:any={})=>({ready:true,selectedIds:['a'],allowUnfiled:false,allowNotebookManagement:false,scopeRevision:'initial',notebooks:[{id:'a'},{id:'b'}],...patch});
const choice=(notebookIds=['a'],extra:any={})=>({notebookIds,allowUnfiled:false,allowNotebookManagement:false,...extra});

test('checking status and refreshing notebooks retains all explicit draft choices, without selecting new notebooks',()=>{
 const draft=new Draft();draft.refresh(view());assert.equal(draft.dirty,false);
 draft.capture(choice(['b'],{allowUnfiled:true,allowNotebookManagement:true}));
 draft.refresh(view());draft.refresh(view({notebooks:[{id:'a'},{id:'b'},{id:'new'}]}));
 assert.deepEqual(draft.selection,choice(['b'],{allowUnfiled:true,allowNotebookManagement:true}));assert.equal(draft.dirty,true);assert.equal(draft.conflict,false);
});

test('unavailable selected notebooks are removed and never silently reselected when they return',()=>{
 const draft=new Draft();const initial=view({selectedIds:['a','b']});draft.refresh(initial);
 draft.refresh({...initial,notebooks:[{id:'a'}]});assert.deepEqual(draft.selection.notebookIds,['a']);assert.equal(draft.removed,1);assert(draft.dirty);
 draft.refresh(initial);assert.deepEqual(draft.selection.notebookIds,['a']);assert(draft.dirty);
});

test('external authorization changes keep the draft but require explicit review before rebasing',()=>{
 const draft=new Draft();draft.refresh(view());draft.capture(choice(['a','b'],{allowNotebookManagement:true}));
 draft.refresh(view({scopeRevision:'external',selectedIds:['b'],allowUnfiled:true}));
 assert.equal(draft.conflict,true);assert.equal(draft.revision,'initial');assert.deepEqual(draft.selection.notebookIds,['a','b']);
 draft.resolve(true);assert.equal(draft.conflict,false);assert.equal(draft.revision,'external');assert.equal(draft.selection.allowNotebookManagement,true);assert(draft.dirty);
 draft.refresh(view({scopeRevision:'external-again',selectedIds:['a']}));assert(draft.conflict);
});

test('choosing saved scope replaces the draft including both independent permission flags',()=>{
 const draft=new Draft();draft.refresh(view());draft.capture(choice(['b'],{allowNotebookManagement:true}));
 draft.refresh(view({scopeRevision:'external',selectedIds:['a'],allowUnfiled:true}));draft.resolve(false);
 assert.deepEqual(draft.selection,choice(['a'],{allowUnfiled:true}));assert.equal(draft.dirty,false);assert.equal(draft.conflict,false);
});

test('successful save acknowledges the returned revision and clears unsaved state',()=>{
 const draft=new Draft();draft.refresh(view());draft.capture(choice(['b']));
 draft.refresh(view({selectedIds:['b'],scopeRevision:'saved'}),{committed:true});
 assert.equal(draft.dirty,false);assert.equal(draft.revision,'saved');assert.deepEqual(draft.selection.notebookIds,['b']);
});

test('lost session clears page-only choices and does not carry them into a later login',()=>{
 const draft=new Draft();draft.refresh(view());draft.capture(choice(['b'],{allowUnfiled:true,allowNotebookManagement:true}));
 assert.equal(draft.refresh({ready:false}).cleared,true);assert.equal(draft.dirty,false);assert.equal(draft.empty,true);
 draft.refresh(view());assert.deepEqual(draft.selection,choice());
});

test('unchanged checkbox order is not a modification and duplicate IDs do not expand scope',()=>{
 const draft=new Draft();draft.refresh(view({selectedIds:['a','b']}));draft.capture(choice(['b','a','a']));assert.equal(draft.dirty,false);
});

test('an untouched form adopts newly saved authorization without inventing a local conflict',()=>{
 const draft=new Draft();draft.refresh(view());draft.refresh(view({scopeRevision:'external',selectedIds:['b'],allowNotebookManagement:true}));
 assert.equal(draft.conflict,false);assert.equal(draft.dirty,false);assert.deepEqual(draft.selection,choice(['b'],{allowNotebookManagement:true}));
});

test('management permission alone never makes an empty note scope saveable',()=>{
 const draft=new Draft();draft.refresh(view());draft.capture(choice([],{allowNotebookManagement:true}));assert(draft.empty);assert(draft.dirty);
 draft.capture(choice([],{allowUnfiled:true}));assert.equal(draft.empty,false);
});
