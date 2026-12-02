import { describe, expect, it } from 'vitest'
import { renderedToRawOffset } from './caret'

describe('renderedToRawOffset', () => {
  it('skips the Markdown syntax that rendering removed', () => {
    // rendered "make it bold now" — click after "bold" (offset 12)
    expect(renderedToRawOffset('make it **bold** now', 'make it bold now', 12)).toBe(14)
    // rendered "see Alias here" — click after "Alias" (offset 9)
    const raw = 'see [[Note|Alias]] here'
    expect(raw.slice(0, renderedToRawOffset(raw, 'see Alias here', 9)!)).toBe('see [[Note|Alias')
  })
  it('is the identity for plain prose', () => {
    expect(renderedToRawOffset('plain words', 'plain words', 5)).toBe(5)
  })
  it('gives up when the texts do not line up', () => {
    expect(renderedToRawOffset('$x^2$', 'x²', 2)).toBeNull()
  })
  it('skips hidden Markdown link URLs and wikilink targets without matching characters inside them', () => {
    const rawLink = 'visit [site](https://example.com/test) today'
    const renderedLink = 'visit site today'
    // Click right before 'today' (offset 11 in rendered) — must NOT stop on 't' inside 'https://example.com/test'!
    expect(rawLink.slice(renderedToRawOffset(rawLink, renderedLink, 11)!)).toBe('today')

    const rawWiki = 'talk to [[People/Alice Smith|Alice]] soon'
    const renderedWiki = 'talk to Alice soon'
    expect(rawWiki.slice(renderedToRawOffset(rawWiki, renderedWiki, 14)!)).toBe('soon')
  })
  it('skips %%comments%% and image embeds cleanly', () => {
    const raw = 'before %%secret note%% after'
    const rendered = 'before  after'
    expect(raw.slice(renderedToRawOffset(raw, rendered, 8)!)).toBe('after')
  })
})
