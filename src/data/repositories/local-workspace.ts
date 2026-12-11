function openDeviceBindings() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("panam-b1-device", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("workspace");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** A device-local binding. It never opens or changes either financial database. */
export async function legacyWorkspaceOwner(
  claim?: string,
  check?: () => void,
): Promise<string | undefined> {
  const db = await openDeviceBindings();
  try {
    check?.();
    return await new Promise<string | undefined>((resolve, reject) => {
      const tx = db.transaction("workspace", claim ? "readwrite" : "readonly");
      const store = tx.objectStore("workspace");
      const read = store.get("legacy-owner");
      let owner: string | undefined;
      read.onsuccess = () => {
        if (typeof read.result === "string") owner = read.result;
        else if (claim) {
          try {
            check?.();
            owner = claim;
            store.add(claim, "legacy-owner");
          } catch (error) {
            tx.abort();
            reject(error);
          }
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

/** Stores which local copy to open independently of the financial database. */
export async function downloadedWorkspaceSelected(
  ownerId: string,
  selected?: boolean,
  access?: { signal: AbortSignal; check: () => void },
) {
  const db = await openDeviceBindings();
  try {
    access?.check();
    return await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction("workspace", selected === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("workspace");
      const key = `downloaded:${ownerId}`;
      const read = store.get(key);
      let failure: unknown;
      const abort = () => {
        try {
          tx.abort();
        } catch (error) {
          if (!(error instanceof DOMException) || error.name !== "InvalidStateError") throw error;
        }
      };
      access?.signal.addEventListener("abort", abort);
      read.onsuccess = () => {
        try {
          access?.check();
          if (selected !== undefined) store.put(selected, key);
        } catch (error) {
          failure = error;
          abort();
        }
      };
      tx.oncomplete = () => {
        access?.signal.removeEventListener("abort", abort);
        resolve(selected ?? read.result === true);
      };
      tx.onabort = () => {
        access?.signal.removeEventListener("abort", abort);
        reject(failure ?? access?.signal.reason ?? tx.error);
      };
    });
  } finally {
    db.close();
  }
}

/** A missing selection is eligible for automatic resolution. An explicit false is not. */
export async function downloadedWorkspaceSelection(ownerId: string) {
  const db = await openDeviceBindings();
  try {
    return await new Promise<boolean | undefined>((resolve, reject) => {
      const tx = db.transaction("workspace", "readonly");
      const read = tx.objectStore("workspace").get(`downloaded:${ownerId}`);
      tx.oncomplete = () => resolve(typeof read.result === "boolean" ? read.result : undefined);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function selectDownloadedWorkspaceAutomatically(
  ownerId: string,
  previous: true | undefined,
  legacyOwner: string | undefined,
  signal: AbortSignal,
  check: () => void,
) {
  const db = await openDeviceBindings();
  try {
    check();
    return await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction("workspace", "readwrite");
      const store = tx.objectStore("workspace");
      const owner = store.get("legacy-owner");
      const key = `downloaded:${ownerId}`;
      const selection = store.get(key);
      let selected = false;
      let failure: unknown;
      const abort = () => {
        try {
          tx.abort();
        } catch (error) {
          if (!(error instanceof DOMException) || error.name !== "InvalidStateError") throw error;
        }
      };
      signal.addEventListener("abort", abort);
      selection.onsuccess = () => {
        try {
          check();
          if (owner.result !== legacyOwner) return;
          if (selection.result === true) {
            selected = true;
          } else if (selection.result === previous) {
            store.put(true, key);
            selected = true;
          }
        } catch (error) {
          failure = error;
          abort();
        }
      };
      tx.oncomplete = () => {
        signal.removeEventListener("abort", abort);
        resolve(selected);
      };
      tx.onabort = () => {
        signal.removeEventListener("abort", abort);
        reject(failure ?? signal.reason ?? tx.error);
      };
    });
  } finally {
    db.close();
  }
}
