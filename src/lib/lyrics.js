export function cleanTrackMeta(title, artist) {
  const cleanTitle = String(title ?? '')
    .replace(/\s*[\(\[](?:feat\.|ft\.|with).*?[\)\]]/gi, '')
    .replace(/\s*[\(\[](?:(?:official\s*(?:music\s*)?(?:video|audio))|visualizer|lyrics?|hd|4k|remastered).*?[\)\]]/gi, '')
    .replace(/\s+-\s+.*$/, '')
    .replace(/\s+/g, ' ')
    .trim()

  const cleanArtist = String(artist ?? '')
    .replace(/\s*-\s*Topic(?=\s*(?:,|$))/i, '')
    .replace(/,.*$/, '')
    .replace(/\s+/g, ' ')
    .trim()

  return { cleanTitle, cleanArtist }
}
