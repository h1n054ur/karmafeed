/**
 * Pictures inside a text post: Reddit writes each as a preview.redd.it (or i.redd.it) link where it sits in the text.
 * They come out of the text and into the card's gallery, as their originals (i.redd.it/<id>.<ext>, verified to load).
 * Pure.
 */
const INLINE =
  /https:\/\/(?:preview|i)\.redd\.it\/(?:[\w-]*?-v0-)?([a-z0-9]+)\.(png|jpe?g|gif|webp)(?:\?[^\s)"<]*)?/gi;

export function inlineImages(text: string): { text: string; images: string[] } {
  const images: string[] = [];
  const cleaned = text.replace(INLINE, (_, id: string, ext: string) => {
    const url = `https://i.redd.it/${id}.${ext.toLowerCase()}`;
    if (!images.includes(url)) images.push(url);
    return "";
  });
  return {
    text: cleaned
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    images,
  };
}
