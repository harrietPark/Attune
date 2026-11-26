/**
 * The talk title is the best hint we have: it names the topic in the speaker's own words.
 * Keywords may not contain <, > or line breaks (the API rejects the session otherwise).
 */
export function transcriptionHints(title: string): { prompt?: string; keywords?: string[] } {
  const clean = title.replace(/[<>\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!clean || /^demo talk$/i.test(clean)) return {}
  return { prompt: `A live talk titled "${clean}", one speaker presenting to an audience.`, keywords: [clean] }
}
