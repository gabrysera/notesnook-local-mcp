import {AsyncLocalStorage} from 'node:async_hooks';
import {assertTransactionDatabase} from './official-core.js';
import {EditorError} from './editor-error.js';
import type {CoreDatabase,Atomic} from './core-contract.js';
// Resolve the public transaction for each access, including services retaining
// this facade. Note changes and SQL receipts share it; no private field swaps.
export function coreTransactionContext(root:CoreDatabase):{db:CoreDatabase;atomic:Atomic}{
 const scope=new AsyncLocalStorage<{db:CoreDatabase;active:boolean}>();
 let tail:Promise<unknown>=Promise.resolve();
 const current=()=>{
  const state=scope.getStore();
  if(state&&!state.active)throw new EditorError('CORE_TRANSACTION_CLOSED','The local transaction has already completed');
  return state?.db||root;
 };
 const db=new Proxy(root,{
  get(_target,key){const target=current(),value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;},
  set(_target,key,value){return Reflect.set(current(),key,value);}
 });
 const atomic:Atomic=<T>(fn:()=>Promise<T>):Promise<T>=>{
  if(scope.getStore()){current();return fn();}
  const next=tail.then(()=>root.transaction(async tx=>{
   assertTransactionDatabase(root,tx);
   const state={db:tx as unknown as CoreDatabase,active:true};
   try{return await scope.run(state,fn);}finally{state.active=false;}
  }));
  tail=next.catch(()=>{});return next;
 };
 return {db,atomic};
}
