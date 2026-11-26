import { describe, expect, it } from 'vitest'
import { transcriptionHints } from './hints'

describe('transcription hints', () => {
  it('uses the talk title as prompt and keyword', () => {
    expect(transcriptionHints('Pricing that scales')).toEqual({
      prompt: 'A live talk titled "Pricing that scales", one speaker presenting to an audience.',
      keywords: ['Pricing that scales'],
    })
  })
  it('drops characters the API rejects and skips the placeholder title', () => {
    expect(transcriptionHints('Q3 <draft>\nplan').keywords).toEqual(['Q3 draft plan'])
    expect(transcriptionHints('Demo talk')).toEqual({})
    expect(transcriptionHints('  ')).toEqual({})
  })
})
