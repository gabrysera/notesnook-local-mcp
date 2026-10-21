import {openCore} from '../../src/core.js';
import {Bridge} from '../../src/bridge.js';
const [dir,planId,mode]=process.argv.slice(2);
const core=await openCore('isolated crash passphrase',dir),b=new Bridge(core,true);
if(mode==='mid-transaction'){
 const add=core.db.notes.add.bind(core.db.notes);core.db.notes.add=async(...args:any[])=>{await add(...args);process.exit(74);};
}else{
 const write=core.storage.write.bind(core.storage);core.storage.write=async(key:string,value:any)=>{
  if(key==='plan:'+planId&&value.engine&&value.items[0].after)process.exit(73);
  return write(key,value);
 };
}
await b.apply(planId,true);process.exit(1);
