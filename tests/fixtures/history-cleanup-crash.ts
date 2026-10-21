import {openCore} from '../../src/core.js';
import {RecordMaintenance} from '../../src/record-maintenance.js';
const [dir,id,mode]=process.argv.slice(2),core=await openCore('isolated history migration passphrase',dir);
if(mode==='mid-delete'){
 const remove=core.records.remove.bind(core.records);core.records.remove=async(key:string)=>{await remove(key);process.exit(76);};
}
await new RecordMaintenance(core).apply(id,true);process.exit(77);
