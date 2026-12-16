/**
 * Messages read as English: "is a Date", "is an Error".
 */

/** "a" or "an" for a word, by how it starts: "a Date", "an Error", "a Uint8Array", "an undefined". */
export function article(word: string): "a" | "an" {
  return /^(?:[aeio]|un(?!i))/i.test(word) ? "an" : "a";
}
