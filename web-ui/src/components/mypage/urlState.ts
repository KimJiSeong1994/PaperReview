/** Records the open bookmark in the URL while preserving the other query parameters. */
export function paramsWithBookmark(prev: URLSearchParams, id: string): URLSearchParams {
  const next = new URLSearchParams(prev);
  next.set('bookmark', id);
  return next;
}
