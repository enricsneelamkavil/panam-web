/** A device-local binding. It never opens or changes either financial database. */
export async function legacyWorkspaceOwner(claim?: string): Promise<string | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("panam-b1-device", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("workspace");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      const tx = db.transaction("workspace", claim ? "readwrite" : "readonly");
      const store = tx.objectStore("workspace");
      const read = store.get("legacy-owner");
      let owner: string | undefined;
      read.onsuccess = () => {
        if (typeof read.result === "string") owner = read.result;
        else if (claim) {
          owner = claim;
          store.add(claim, "legacy-owner");
        }
      };
      tx.oncomplete = () => resolve(owner);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
