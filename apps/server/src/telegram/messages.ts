// Telegram messages sent when a talk ends: the speaker's recap and each opted-in attendee's notes.
// HTML parse mode; kept under Telegram's 4,096-character limit.
import { formatClock, percents, type Notes, type Recap } from '@attune/protocol'

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
const minutes = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} min`
const STATUS = { open: 'not answered', seen: 'seen, not answered', answering: 'answered', answered: 'answered' } as const
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

/** Keeps a message under Telegram's limit by cutting at a line break: every tag and entity here opens and
 *  closes on one line, so the HTML stays valid (a cut inside "<b>" or "&amp;" makes Telegram reject it). */
export function cap(text: string, max = 3900): string {
  if (text.length <= max) return text
  const out: string[] = []
  let n = 0
  for (const line of text.split('\n')) {
    if (n + line.length + 1 > max - 2) break
    out.push(line)
    n += line.length + 1
  }
  return `${out.join('\n')}\n…`
}

function polls(list: { question: string; options: string[]; votes: number[]; total: number }[]): string {
  return list.map((p) => `${esc(p.question)}\n${p.options.map((o, i) => `${esc(o)} ${percents(p.votes)[i]}%`).join(' · ')} (${p.total} ${p.total === 1 ? "vote" : "votes"})`).join('\n\n')
}

export function recapMessage(r: Recap): string {
  const parts = [`<b>Recap · ${esc(r.title)}</b>\n${minutes(r.durationMs)} · up to ${r.peak} people`]
  if (r.summary.length) parts.push(`<b>Summary</b>\n${r.summary.map((l) => `• ${esc(l)}`).join('\n')}`)
  parts.push(
    r.lost.length
      ? `<b>Where people got lost</b>\n${r.lost.map((l) => {
          const check = l.check ? ` → after your re-explanation: clearer ${l.check.clearer} of ${l.check.asked}` + (l.check.stillLost ? `, still lost ${l.check.stillLost}` : '') : ' (no check)'
          return `• ${esc(l.topic)}: ${people(l.count)} at “${esc(l.quote)}”${check}`
        }).join('\n')}`
      : '<b>Where people got lost</b>\nNobody signalled being lost. 🎯',
  )
  if (r.liked.length) {
    parts.push(`<b>👍 Good points</b> (${r.likes} in all)\n${r.liked.map((l) => `• ${formatClock(l.t)} “${esc(l.quote)}”: ${people(l.count)}`).join('\n')}`)
  }
  if (r.questions.length) {
    const open = r.questions.filter((q) => q.status !== 'answered' && q.status !== 'answering')
    parts.push(`<b>Questions</b>\n${r.questions.map((q) => `• ${esc(q.text)} (▲ ${q.votes}, ${STATUS[q.status]})`).join('\n')}` +
      (open.length ? `\n\n${open.length} not answered live. Attendees who asked them are anonymous; you can answer in your follow-up.` : ''))
  }
  if (r.polls.length) parts.push(`<b>Polls</b>\n${polls(r.polls)}`)
  parts.push('The transcript has been deleted. Attendees got their own notes.')
  return cap(parts.join('\n\n'))
}

export function notesMessage(n: Notes): string {
  const parts = [`<b>Your notes · ${esc(n.title)}</b>\n${minutes(n.durationMs)}`]
  if (n.lost.length) {
    parts.push(`<b>Where you got lost</b>\n${n.lost.map((l) => {
      let s = `• ${formatClock(l.t)} “${esc(l.sentence)}”`
      if (l.reexplained) s += `\n  The speaker re-explained: “${esc(l.reexplained)}”`
      if (l.yourAnswer) s += `\n  You said: ${l.yourAnswer === 'clearer' ? 'clearer' : 'still lost'}.`
      return s
    }).join('\n')}`)
  }
  if (n.liked.length) parts.push(`<b>👍 Good points you marked</b>\n${n.liked.map((l) => `• ${formatClock(l.t)} “${esc(l.sentence)}”`).join('\n')}`)
  if (n.summary.length) parts.push(`<b>Summary</b>\n${n.summary.map((l) => `• ${esc(l)}`).join('\n')}`)
  const mine = n.questions.filter((q) => q.mine)
  if (mine.length) parts.push(`<b>Your questions</b>\n${mine.map((q) => `• ${esc(q.text)} (${STATUS[q.status]})`).join('\n')}`)
  if (n.polls.length) parts.push(`<b>Polls</b>\n${polls(n.polls)}`)
  parts.push('Attune never stored the audio, and the transcript has been deleted.')
  return cap(parts.join('\n\n'))
}
