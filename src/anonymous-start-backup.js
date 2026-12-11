// IndexedDB fallback for the existing anonymous start receipts. No result
// or player names are persisted here. A cold read never creates a database.
export function createGuestStartBackup(indexedDB) {
  if (!indexedDB) return null;
  const factory=typeof indexedDB==='function'?indexedDB:()=>indexedDB;
  const name='tomatooku:anonymous-start-backup:v1', store='records';
  const open=create=>new Promise((resolve,reject)=>{
    const storage=factory();
    if(!storage){reject(Error('guest backup unavailable'));return;}
    const req=storage.open(name,1);
    let absent=false, blocked=false;
    req.onblocked=()=>{blocked=true;reject(Error('guest backup blocked'));};
    req.onerror=()=>absent?resolve(null):reject(req.error);
    req.onupgradeneeded=()=>{
      if(!create){absent=true;req.transaction.abort();return;}
      req.result.createObjectStore(store);
    };
    req.onsuccess=()=>{if(blocked)req.result.close();else resolve(req.result);};
  });
  async function transact(mode,run) {
    const db=await open(mode==='readwrite');
    if(!db)return [];
    try {
      return await new Promise((resolve,reject)=>{
        const tx=db.transaction(store,mode);
        let outcome;
        tx.oncomplete=()=>resolve(outcome);
        tx.onabort=()=>reject(tx.error??Error('guest backup aborted'));
        run(tx.objectStore(store),value=>{outcome=value;});
      });
    }finally{db.close();}
  }
  return {
    list(){
      return transact('readonly',(journal,done)=>{
        const rows=[],cursor=journal.openCursor();
        cursor.onsuccess=()=>{
          const row=cursor.result;
          if(!row){done(rows);return;}
          rows.push([row.key,row.value]);row.continue();
        };
      });
    },
    update(key,value,merge){
      return transact('readwrite',(journal,done)=>{
        const read=journal.get(key);
        read.onsuccess=()=>{
          const next=read.result===undefined?value:merge(read.result,value);
          if(next===null){done(false);return;}
          journal.put(next,key);
          done(true);
        };
      });
    },
  };
}
