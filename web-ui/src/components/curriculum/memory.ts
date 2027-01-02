// Keep only navigation IDs in the browser. Never store a shared URL, token or report.
export interface Selection {
  course: string | null;
  module: string | null;
  paper: string | null;
}

function accountKey() {
  const username = localStorage.getItem('username');
  return username ? 'curriculum.location.' + encodeURIComponent(username) : null;
}

export function lastSelection(course: string | null): Selection | null {
  try {
    const key = accountKey();
    if (!key) return null;
    const id = course || localStorage.getItem(key);
    if (!id) return null;
    const position = new URLSearchParams(localStorage.getItem(key + '|' + encodeURIComponent(id)) ?? '');
    return { course: id, module: position.get('module'), paper: position.get('paper') };
  } catch { return null; }
}

export function rememberSelection({ course, module, paper }: Selection) {
  if (!course) return;
  try {
    const key = accountKey();
    if (!key) return;
    const position = new URLSearchParams();
    if (module) position.set('module', module);
    if (paper) position.set('paper', paper);
    localStorage.setItem(key + '|' + encodeURIComponent(course), position.toString());
    // Looking into a course is not studying it: only an open paper moves the resume link.
    if (paper) localStorage.setItem(key, course);
  } catch { /* The URL remains usable when storage is unavailable. */ }
}

/** A read mark counts as studying even when no paper is open. */
export function rememberStudied(course: string) {
  try {
    const key = accountKey();
    if (key) localStorage.setItem(key, course);
  } catch { /* Storage is optional. */ }
}

export function forgetSelection(course: string) {
  try {
    const key = accountKey();
    if (!key) return;
    if (localStorage.getItem(key) === course) localStorage.removeItem(key);
    localStorage.removeItem(key + '|' + encodeURIComponent(course));
  } catch { /* Storage is optional. */ }
}

export function savedReviewKey(course: string, module: string | null, paper: string | null) {
  return JSON.stringify([course, module, paper]);
}

export function rememberedReviews(): Map<string, string> {
  try {
    const key = accountKey();
    if (key) return new Map(JSON.parse(sessionStorage.getItem(key + '|reviews|session') ?? '[]'));
  } catch { /* Fall back to in-memory results. */ }
  return new Map();
}

export function rememberReviews(reviews: Map<string, string>) {
  try {
    const key = accountKey();
    if (key) sessionStorage.setItem(key + '|reviews|session', JSON.stringify([...reviews]));
  } catch { /* The current page still holds the results. */ }
}
