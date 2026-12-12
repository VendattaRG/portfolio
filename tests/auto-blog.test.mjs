import { describe, expect, it } from 'vitest'
import { isDue, lastFailure, nextPostDate } from '../scripts/auto-blog.mjs'

describe('lastFailure', () => {
  const ok = '2026-11-17T21:00:16.130Z published content/blog/x.mdx'
  const failed =
    '2026-11-23T01:49:03.051Z FAILED: Command failed: git push origin main\nremote: Permission denied\n'

  it('reports a failure that is the newest outcome, even when its error spans lines', () => {
    expect(lastFailure(`${ok}\n2026-11-23T01:44:57.000Z run started\n${failed}`)).toBe('Command failed: git push origin main')
  })

  it('stays quiet once a later run published', () => {
    expect(lastFailure(`${failed}${ok}\n`)).toBeNull()
  })

  it('stays quiet with no log', () => {
    expect(lastFailure('')).toBeNull()
  })
})

// 2026-11-13 is a Friday; its week starts Monday 2026-11-09.
describe('isDue', () => {
  it('is due when nothing is dated this week', () => {
    expect(isDue(['2026-11-02', '2026-11-08'], '2026-11-13')).toBe(true)
  })

  it('is due with one post earlier this week', () => {
    expect(isDue(['2026-11-09'], '2026-11-13')).toBe(true)
  })

  it('is not due once two posts are dated this week', () => {
    expect(isDue(['2026-11-09', '2026-11-11'], '2026-11-13')).toBe(false)
  })

  it('posts at most once a day', () => {
    expect(isDue(['2026-11-13'], '2026-11-13')).toBe(false)
  })

  it('treats Sunday as the end of the week, not the start', () => {
    expect(isDue(['2026-11-09', '2026-11-10'], '2026-11-15')).toBe(false)
    expect(isDue(['2026-11-09', '2026-11-10'], '2026-11-16')).toBe(true)
  })
})

describe('nextPostDate', () => {
  const owed = ['2026-12-05', '2026-11-26']

  it("dates the week's own posts today, before any missed post", () => {
    expect(nextPostDate(['2026-11-23'], '2026-12-12', owed)).toBe('2026-12-12')
  })

  it('once the week has its two, dates the post on the oldest missed day', () => {
    expect(nextPostDate(['2026-12-07', '2026-12-08'], '2026-12-12', owed)).toBe('2026-11-26')
  })

  it('skips a missed day that already has a post', () => {
    expect(nextPostDate(['2026-11-26', '2026-12-07', '2026-12-08'], '2026-12-12', owed)).toBe('2026-12-05')
  })

  it('has nothing to post when the week is full and nothing is owed', () => {
    expect(nextPostDate(['2026-12-07', '2026-12-08'], '2026-12-12')).toBeNull()
  })
})
