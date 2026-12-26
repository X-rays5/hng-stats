/**
 * Ask the browser to mark this origin's storage as persistent so localStorage
 * settings, service worker, and push subscription state are not evicted under
 * storage pressure. Safe to call repeatedly; browsers may deny without a user
 * gesture, so callers can also invoke it from interactive actions.
 */
let inFlight: Promise<boolean> | null = null;

export function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) {
    return Promise.resolve(false);
  }
  const storage = navigator.storage;
  const run = async (): Promise<boolean> => {
    try {
      if (storage.persisted && (await storage.persisted())) return true;
    } catch {
      // Fall through and try requesting persistence.
    }
    try {
      return await storage.persist();
    } catch {
      return false;
    }
  };
  if (!inFlight) {
    inFlight = run().then((granted) => {
      // Allow a later user-gesture call to retry if persistence was denied.
      if (!granted) inFlight = null;
      return granted;
    });
  }
  return inFlight;
}
