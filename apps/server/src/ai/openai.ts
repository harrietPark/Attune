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
      cfg.log(`[ai] ${name} failed: HTTP ${res.status}`)
      return null
    }
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    const out = JSON.parse(body.choices?.[0]?.message?.content ?? 'null') as T | null
    cfg.log(`[ai] ${name} in ${Date.now() - t0} ms`)
    return out
  } catch (error) {
    cfg.log(`[ai] ${name} failed${error instanceof Error ? ` (${error.name})` : ''}`)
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

export interface PollGuess {
  kind: 'poll' | 'open' | 'rhetorical' | 'none'
  question: string
  options: string[]
}

/**
 * Did the speaker just ask the room something they could vote on? Returns the question as a short
 * poll title and 2–4 short options (yes/no questions become Yes / No), or null.
 */
export async function classifyPoll(cfg: AiConfig, sentence: string, before: string[] = []): Promise<PollGuess | null> {
  return json<PollGuess>(
    cfg,
    'poll',
    'A speaker is giving a live talk. Decide whether the LAST sentence asks the audience something they could answer ' +
      'by voting on a few fixed options. kind: "poll" for a question with 2 to 4 answer choices (named options, or a ' +
      'yes/no question: options "Yes" and "No"); "open" for a question that needs free-text answers; "rhetorical" when ' +
      'the speaker answers it themselves or it is not really for the audience; "none" when it is not a question. ' +
      'For a poll, question: the question as the speaker meant it, at most 80 characters; options: 2 to 4 short ' +
      'choices in the speaker’s words, at most 24 characters each, no punctuation. Otherwise question "" and options []. ' +
      'The choices may be in Earlier (said just before) or in the last sentence. A which/what question whose choices ' +
      'are in neither is "none": they usually come in the next sentence. Never invent Yes/No for a which/what question.',
    `Earlier: ${before.join(' ').slice(-500)}\n\nLast sentence: ${sentence.slice(0, 400)}`,
    {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['poll', 'open', 'rhetorical', 'none'] },
        question: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } },
      },
      required: ['kind', 'question', 'options'],
      additionalProperties: false,
    },
  )
}

/** Anonymous questions are shown to everyone: allow real questions and comments, hold abuse and spam. */
export async function moderateQuestion(cfg: AiConfig, text: string, talkTitle: string): Promise<{ allowed: boolean; reason: string } | null> {
  return json<{ allowed: boolean; reason: string }>(
    cfg,
    'question_filter',
    'Attendees of a live talk send anonymous questions that everyone in the room can read. Allow genuine questions ' +
      'and comments, including critical or off-topic ones. Hold insults, harassment, hate, sexual content, spam, ' +
      'and personal data about someone (phone numbers, addresses). reason: one short sentence for the asker, only when held; ' +
      'otherwise "".',
    `Talk: ${talkTitle}\n\nQuestion: ${text.slice(0, 300)}`,
    {
      type: 'object',
      properties: { allowed: { type: 'boolean' }, reason: { type: 'string' } },
      required: ['allowed', 'reason'],
      additionalProperties: false,
    },
  )
}

const lines = { type: 'object', properties: { lines: { type: 'array', items: { type: 'string' } } }, required: ['lines'], additionalProperties: false }

function clip(out: { lines: string[] } | null, n: number, max: number): string[] {
  return (out?.lines ?? []).map((l) => l.trim().replace(/^[-•·]\s*/, '')).filter(Boolean).slice(0, n).map((l) => (l.length > max ? `${l.slice(0, max - 1)}…` : l))
}

/** Three short lines on what the talk covered, for the recap and everyone's notes. */
export async function summarizeTalk(cfg: AiConfig, title: string, transcript: string[]): Promise<string[]> {
  if (transcript.length === 0) return []
  const text = transcript.join(' ')
  const out = await json<{ lines: string[] }>(
    cfg,
    'summary',
    'Summarize a live talk from its transcript in exactly 3 short lines, at most 90 characters each, in the speaker’s ' +
      'own terms. Facts and decisions only, no opinions, no "the speaker said". Plain sentences without bullets.',
    `Talk: ${title}\n\nTranscript: ${text.length > 40_000 ? text.slice(-40_000) : text}`,
    lines,
  )
  return clip(out, 3, 100)
}

/** Three very short lines on the last few minutes, for someone who drifted off. */
export async function catchUp(cfg: AiConfig, recent: string[]): Promise<string[]> {
  if (recent.length === 0) return []
  const out = await json<{ lines: string[] }>(
    cfg,
    'catch_up',
    'Someone in the audience drifted off. From the last minutes of a live talk, write the 3 most important points, ' +
      'in order. Each line is one complete point of at most 40 characters, compressed like a note: "Above 10 seats: ' +
      '$8 per seat a month". Never split one sentence across lines. No bullets, no "the speaker".',
    recent.join(' ').slice(-6000),
    lines,
  )
  return clip(out, 3, 48)
}
