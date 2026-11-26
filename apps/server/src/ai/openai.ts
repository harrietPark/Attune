// Small OpenAI calls with JSON-schema outputs. Every call has a 6 s cap and a fallback,
// so the live loop never waits on AI.

export interface AiConfig {
  apiKey?: string
  model: string
  log: (msg: string) => void
}

async function json<T>(cfg: AiConfig, name: string, system: string, user: string, schema: object): Promise<T | null> {
  if (!cfg.apiKey) return null
  const t0 = Date.now()
  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model,
        reasoning_effort: 'none',
        max_completion_tokens: 200,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
      }),
      signal: AbortSignal.timeout(6000),
    })
    if (!res.ok) {
      cfg.log(`[ai] ${name} failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`)
      return null
    }
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    const out = JSON.parse(body.choices?.[0]?.message?.content ?? 'null') as T | null
    cfg.log(`[ai] ${name} in ${Date.now() - t0} ms`)
    return out
  } catch (e) {
    cfg.log(`[ai] ${name} failed: ${String(e)}`)
    return null
  }
}

/**
 * Two to four words naming the sentence listeners got lost at (context helps with pronouns), or null.
 * Sentence case, like the lens card: "Per-seat pricing".
 */
export async function topicLabel(cfg: AiConfig, quote: string, before: string[] = []): Promise<string | null> {
  if (!quote) return null
  const out = await json<{ topic: string }>(
    cfg,
    'topic',
    'Listeners of a live talk got lost at one sentence. Name what THAT sentence is about in 2 to 4 words, ' +
      'at most 24 characters, sentence case, using the speaker’s own terms. The context is only there to resolve ' +
      'words like "that" or "it". No quotes, no trailing period.',
    `Context: ${before.join(' ').slice(-600)}\n\nSentence they got lost at: ${quote.slice(0, 600)}`,
    { type: 'object', properties: { topic: { type: 'string' } }, required: ['topic'], additionalProperties: false },
  )
  const topic = out?.topic?.trim().replace(/^["“]|["”.]$/g, '')
  return topic ? (topic[0].toUpperCase() + topic.slice(1)).slice(0, 28) : null
}
