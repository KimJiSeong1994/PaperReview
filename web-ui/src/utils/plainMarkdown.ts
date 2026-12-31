// A title can be imported from a third party. Keep it plain even in Markdown renderers
// that allow inline HTML, link definitions or embedded images.
export function plainMarkdown(text: string) {
  return text.replace(/\s+/g, ' ').trim().replace(/[\\`*_{}[\]()#|!~]/g, '\\$&')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
