import {AsyncLocalStorage} from 'node:async_hooks';
import {transactionBoundary} from './official-core.js';
import type {CoreDatabase,BridgeSql,Atomic} from './core-contract.js';
export function coreAtomic(db:CoreDatabase):Atomic{
 const scope=new AsyncLocalStorage<boolean>();let tail:Promise<unknown>=Promise.resolve();
 return function atomic<T>(fn:()=>Promise<T>):Promise<T>{
  if(scope.getStore())return fn();
  const next=tail.then(async()=>{
   const boundary=transactionBoundary(db);
   try{return await boundary.transaction.execute(tr=>scope.run(true,async()=>{
    const scoped:BridgeSql=new Proxy(tr,{get(target,property){if(property==='transaction')return ()=>({execute:async(callback:(sql:BridgeSql)=>Promise<unknown>)=>callback(scoped)});const value=Reflect.get(target,property,target);return typeof value==='function'?value.bind(target):value;}});
    return boundary.scoped(scoped,fn);
   }));}catch(e){await boundary.rebuildCaches();throw e;}
  });tail=next.catch(()=>{});return next;
 };
}
