'use strict';

const SENSITIVE_SYNC_FIELDS = new Set([
  'amount','grossAmount','grossTotal','unitPrice','price','dailyPrice','discountAmount',
  'discountTotal','depositAmount','exchangeRate','quantity','available','total',
  'status','accountStatus','accountedAt','accountedBy','equipmentReturned','returnedAt',
  'returnInventoryApplied','closedAt','deleted','cashBox','cashBoxName','shiftId','decision'
]);
function changedKeys(base, next) {
  const keys=new Set([...Object.keys(base||{}),...Object.keys(next||{})]);
  return [...keys].filter(k=>JSON.stringify((base||{})[k])!==JSON.stringify((next||{})[k]));
}
function findSyncConflicts(base, server, client, operationType) {
  const serverChanged=changedKeys(base,server), clientChanged=changedKeys(base,client);
  const overlap=clientChanged.filter(k=>serverChanged.includes(k) && JSON.stringify((server||{})[k])!==JSON.stringify((client||{})[k]));
  const sensitive=clientChanged.filter(k=>serverChanged.includes(k) && SENSITIVE_SYNC_FIELDS.has(k));
  if(operationType==='delete' && serverChanged.length) return [...new Set([...overlap,'$delete-vs-update'])];
  if(server?.deleted===true && operationType!=='delete') return [...new Set([...overlap,'$update-vs-delete'])];
  return [...new Set([...overlap,...sensitive])];
}
module.exports={changedKeys,findSyncConflicts,SENSITIVE_SYNC_FIELDS};
