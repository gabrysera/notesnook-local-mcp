import {acquireProfileLock} from '../../src/profile-lock.js';
const lock=await acquireProfileLock(process.argv[2]);
process.stdout.write('LOCKED\n');
if(process.argv[3]==='exit')process.exit(79);
process.stdin.resume();process.stdin.once('end',async()=>{await lock.release();process.exit(0);});
