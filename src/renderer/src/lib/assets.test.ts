import { describe, expect, it } from 'vitest'
import { assetUrl } from './assets'

describe('assetUrl', () => {
  it('serves vault paths through verso://, encoding each segment once', () => {
    expect(assetUrl('assets/a b.png')).toBe('verso://asset/assets/a%20b.png')
  })

  it('does not double-encode an already URL-encoded Markdown path', () => {
    expect(assetUrl('Personal/Travel/Assets/Meiji%20Shrine.png')).toBe(
      'verso://asset/Personal/Travel/Assets/Meiji%20Shrine.png'
    )
  })

  it('keeps a literal % that is not an escape', () => {
    expect(assetUrl('assets/100%.png')).toBe('verso://asset/assets/100%25.png')
  })

  it('leaves remote and data URLs alone', () => {
    expect(assetUrl('https://x.test/a%20b.png')).toBe('https://x.test/a%20b.png')
    expect(assetUrl('data:image/png;base64,AA')).toBe('data:image/png;base64,AA')
  })
})
