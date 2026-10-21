import {openCore,Storage} from '../../src/core.js';
const [dir,legacyKey]=process.argv.slice(2),save=Storage.prototype.save;
Storage.prototype.save=function(){if(this.dir===dir&&!Object.hasOwn(this.values,legacyKey))process.exit(75);return save.call(this);};
await openCore('isolated history migration passphrase',dir);process.exit(1);
