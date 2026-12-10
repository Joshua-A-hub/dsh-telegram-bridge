/** Text helpers shared by the bridge and the DSH adapter. */

/** Split long text on line boundaries into Telegram-sized chunks. */
export function chunkText(text, size = 3800) {
  const clean = String(text ?? '');
  if (clean.length <= size) return [clean];
  const chunks = [];
  let rest = clean;
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size * 0.5) cut = size;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}
