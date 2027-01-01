// Navigation from home to a new conversation remounts the capability provider.
// Read the tab preference at submission time, even if /api/version is pending.
export function preferredFast(owner?: string) {
  try {
    const name = owner ?? localStorage.getItem('username') ?? '';
    return sessionStorage.getItem('jh.quickSearch:' + name) === '1';
  } catch { return false; }
}
