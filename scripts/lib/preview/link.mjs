// The place a `loog://` link names inside a file, and the place a view reports back.
//
// Loog never reads either one. It carries a string of 1 to 1024 bytes, so what the string says
// belongs to the preview. This file gives every preview the same form: `key=value&key=value`
// with percent-encoded keys and values, so one reader and one writer serve them all and a
// package documents only its own keys.

/** Loog's limit for a reported place, in bytes. */
export const maxLocation = 1024;
const maxPairs = 16;
const maxKey = 32;
const maxValue = 512;

/**
 * The keys and values of a target, as a Map. A key that comes twice keeps its first value.
 * What cannot be read gives an empty Map, so a view treats it like a place it does not know:
 * it says so and stays where it is.
 */
export function parseTarget(text) {
  const target = new Map();
  if (typeof text !== 'string' || !text) return target;
  const parts = text.split('&');
  if (parts.length > maxPairs) return target;
  for (const part of parts) {
    const at = part.indexOf('=');
    if (at <= 0) return new Map();
    let key;
    let value;
    try {
      key = decodeURIComponent(part.slice(0, at));
      value = decodeURIComponent(part.slice(at + 1));
    } catch {
      return new Map();
    }
    if (key.length > maxKey || value.length > maxValue || /\p{Cc}/u.test(key + value)) return new Map();
    if (!target.has(key)) target.set(key, value);
  }
  return target;
}

/**
 * The text for a place, from `[key, value]` pairs in order. Nothing is cut: a place that is cut
 * names another place, so one that does not fit is no place at all and gives `null`.
 */
export function formatLocation(pairs) {
  if (!Array.isArray(pairs)) return null;
  const parts = [];
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair[0] === undefined || pair[1] === undefined || pair[1] === null) continue;
    parts.push(encodeURIComponent(String(pair[0])) + '=' + encodeURIComponent(String(pair[1])));
  }
  const text = parts.join('&');
  return text && Buffer.byteLength(text) <= maxLocation ? text : null;
}

/** A whole number of at least 1 written in digits, or `null`. */
export function positive(text) {
  if (typeof text !== 'string' || !/^[1-9]\d{0,8}$/.test(text)) return null;
  return Number(text);
}
