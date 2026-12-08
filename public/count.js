// The length of a result, like "212 characters · 38 words", for posts and
// ads that have to fit a limit. Emoji count as one character.
export function textCount(text) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  const chars = [...new Intl.Segmenter().segment(s)].length;
  const words = s.split(/\s+/).length;
  return `${chars} character${chars === 1 ? '' : 's'} · ${words} word${words === 1 ? '' : 's'}`;
}
