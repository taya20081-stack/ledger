'use strict';
// Firebase Admin SDK adapter; injected db and verified owner binding.
// The caller must authenticate and validate the existing approval before constructing this adapter.
function createStore(db,FieldPath,boundOwner){
 if(typeof boundOwner!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(boundOwner))throw Error('Invalid owner binding');
 function base(owner){if(owner!==boundOwner)throw Error('Owner mismatch');return db.collection('users').doc(owner)}
 function records(snap){return snap.exists?snap.data().r||{}:{}}
 function parseKV(snap){if(!snap.exists)throw Error('Missing account/category metadata');return JSON.parse(snap.data().j)}
 return {
  isTransient(e){return [4,8,10,13,14,'deadline-exceeded','resource-exhausted','aborted','internal','unavailable'].includes(e?.code)},
  async readMonth(owner,month){return records(await base(owner).collection('mon').doc(month).get())},
  async transaction(owner,fn){
   const root=base(owner);
   return db.runTransaction(async tr=>{
    const receiptRef=id=>root.collection('direct_receipts').doc(id);
    const monthRef=m=>root.collection('mon').doc(m);
    return fn({
     async receipt(id){const s=await tr.get(receiptRef(id));return s.exists?s.data():null},
     async legacyExists(id){return (await tr.get(root.collection('inbox').doc(id))).exists},
     async accounts(){const a=parseKV(await tr.get(root.collection('kv').doc('accts')));return new Map(a.map(x=>[x.id,x]))},
     async categories(){return parseKV(await tr.get(root.collection('kv').doc('cats')))},
     async month(m){return records(await tr.get(monthRef(m)))},
     async write(writes,receipt){
      // Never overwrite a monthly map wholesale; preserve concurrent unrelated records.
      for(const w of writes)tr.set(monthRef(w.month),{r:{[w.row.id]:JSON.stringify(w.row)}},{mergeFields:[new FieldPath('r',w.row.id)]});
      tr.create(receiptRef(receipt.reference),receipt);
     }
    });
   });
  }
 };
}
module.exports={createStore};
