// Compile-only checks: function is never invoked and cannot open a real profile.
import type {CoreSession} from '../src/core-contract.js';
function contracts(core:CoreSession){
 // @ts-expect-error notebook identifiers are strings
 core.db.notes.addToNotebook(42,'note');
 // @ts-expect-error bridge SQL tables have explicit names
 core.db.sql().selectFrom('unknown_bridge_table');
 // @ts-expect-error receipt commit timestamps are numeric
 core.db.sql().insertInto('bridge_operation_receipts').values({id:'x',planKey:'x',unit:'x',payload:'{}',committedAt:'invalid'});
 // @ts-expect-error atomic preserves its callback result type
 const result:Promise<string>=core.atomic(async()=>42);
 return result;
}
void contracts;
