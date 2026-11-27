import { describe, expect, it } from 'vitest'
import { percents } from './index'

describe('percents', () => {
  it('always adds up to 100', () => {
    expect(percents([7, 1])).toEqual([88, 12])
    expect(percents([1, 1, 1])).toEqual([34, 33, 33])
    expect(percents([0, 0])).toEqual([0, 0])
    expect(percents([9, 5])).toEqual([64, 36])
  })
})
