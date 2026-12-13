/**
 * Legacy migration: moves renderer storage entries written under the old
 * project name (`<old>:key`, `<old>-key`, `<old>_key`) to the Instabuild names,
 * so existing logins and saved UI state survive the rename.
 *
 * For each old key: if the new key is missing, the value is copied to it; the old
 * key is then removed. Runs once per page load and is a no-op after the first run.
 * It must run before any store reads localStorage, so main.tsx / renderer.tsx imports
 * this module first for its side effect.
 */

const LEGACY_PREFIX = /^automaker([:_-])/;

function migrateStorage(storage: typeof window.localStorage): void {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && LEGACY_PREFIX.test(key)) keys.push(key);
  }
  for (const oldKey of keys) {
    const newKey = oldKey.replace(LEGACY_PREFIX, 'instabuild$1');
    try {
      if (storage.getItem(newKey) === null) {
        const value = storage.getItem(oldKey);
        if (value !== null) storage.setItem(newKey, value);
      }
      storage.removeItem(oldKey);
    } catch {
      // Storage full or unavailable: keep the old entry and try again next load
    }
  }
}

export function migrateLegacyLocalStorage(): void {
  try {
    migrateStorage(window.localStorage);
    migrateStorage(window.sessionStorage);
  } catch {
    // Storage access denied (e.g. privacy mode): nothing to migrate
  }
}

if (typeof window !== 'undefined') {
  migrateLegacyLocalStorage();
}
