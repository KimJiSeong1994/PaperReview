// Only conversation ids are pinned on this device. Titles still come from the
// authenticated list, so archived or inaccessible conversations never appear.
function storageKey() {
  const owner = localStorage.getItem('username');
  return owner && 'jh.conversationPins:' + owner;
}

export function pinnedThreads(): string[] {
  try {
    const key = storageKey();
    const ids = key && JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}

export function togglePin(id: string): boolean {
  try {
    const key = storageKey();
    if (!key) return false;
    const ids = pinnedThreads();
    localStorage.setItem(key, JSON.stringify(ids.includes(id) ? ids.filter(i => i !== id) : [id, ...ids]));
    return true;
  } catch { return false; }
}
