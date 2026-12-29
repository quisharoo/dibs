/**
 * A UTF-16 offset that keeps both halves of a character on the same page.
 * Keep using code units so issued cursors and length metadata stay valid.
 *
 * @param {string} text
 * @param {number} at
 */
export function boundary(text, at) {
  const high = text.charCodeAt(at - 1);
  const low = text.charCodeAt(at);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff
    ? at - 1
    : at;
}

/** @param {string} text
 * @param {number} limit */
export const excerpt = (text, limit) => text.slice(0, boundary(text, limit));
