const PRIVATE_STORAGE_PREFIXES = ['quizforge_', 'arena_'];

/**
 * Removes user-specific browser data on logout. API responses are never
 * cached by the service worker; this also clears legacy caches from older
 * versions of the app.
 */
export async function clearPrivateClientData(): Promise<void> {
  if (typeof caches !== 'undefined') {
    try {
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => name.startsWith('quizforge-'))
          .map((name) => caches.delete(name))
      );
    } catch {
      // Cache cleanup should never block logout.
    }
  }

  try {
    if (typeof localStorage === 'undefined') return;

    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && PRIVATE_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Storage may be unavailable in private or restricted browser contexts.
  }
}
