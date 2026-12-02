import { describe, expect, it } from 'vitest'
import { makeBlock } from './blocks'
import { blocksToClipboard, htmlToMarkdown, markdownToCleanPlain, markdownToHtml } from './richText'

describe('markdownToHtml', () => {
  it('strips frontmatter and converts headings, inline styles, lists, and tables to semantic HTML', () => {
    const md = [
      '---',
      'title: Demo',
      '---',
      '# Heading',
      '',
      'Read **bold**, *italic*, `code`, and [[Folder/Target|Alias]].',
      '',
      '- [x] Done task',
      '- [ ] Open task',
      '',
      '| Name | Score |',
      '| --- | ---: |',
      '| Alice | 10 |'
    ].join('\n')

    const html = markdownToHtml(md)
    expect(html).not.toContain('title: Demo')
    expect(html).toContain('<h1>Heading</h1>')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('<em>italic</em>')
    expect(html).toContain('<code>code</code>')
    expect(html).toContain('Alias')
    expect(html).toContain('<li>☑ Done task</li>')
    expect(html).toContain('<li>☐ Open task</li>')
    expect(html).toContain('<th style="text-align:right">Score</th>')
  })

  it('flattens wikilinks in clean plain fallback', () => {
    expect(markdownToCleanPlain('---\na: 1\n---\nSee [[Notes/Foo|Bar]] %%secret%% now')).toBe('See Bar  now')
  })
})

describe('htmlToMarkdown', () => {
  it('converts rich HTML links, emphasis, headings, lists, and code into clean Markdown', () => {
    const html =
      '<h2>Summary</h2><p>Check <strong>important</strong> <a href="https://example.com">docs</a> and <code>npm test</code>.</p><ul><li>First</li><li>Second</li></ul>'
    const md = htmlToMarkdown(html, 'Summary\nCheck important docs and npm test.\nFirst\nSecond')
    expect(md).toBe(
      '## Summary\n\nCheck **important** [docs](https://example.com) and `npm test`.\n\n- First\n- Second'
    )
  })

  it('returns null when plain text already contains Markdown syntax', () => {
    expect(htmlToMarkdown('<p>**already md**</p>', '**already md**')).toBeNull()
  })
})

describe('blocksToClipboard', () => {
  it('exports multiple nested bullets as clean rebased plain text and semantic nested HTML lists', () => {
    const sel = [
      makeBlock({ type: 'bullet', level: 1, text: 'Talk to [[People/Ada|Ada]] ^ref1' }),
      makeBlock({ type: 'bullet', level: 2, text: 'Review **Q4** roadmap' }),
      makeBlock({ type: 'task', level: 1, checked: true, text: 'Send recap [[Notes/Weekly]]' })
    ]
    const out = blocksToClipboard(sel)
    expect(out.plain).toBe('- Talk to Ada\n  - Review **Q4** roadmap\n- [x] Send recap Weekly')
    expect(out.html).toBe(
      '<ul><li>Talk to Ada<ul><li>Review <strong>Q4</strong> roadmap</li></ul></li><li>☑ Send recap Weekly</li></ul>'
    )
    // In-app clipBlocks preserve original levels and wikilinks while stripping anchors on copy.
    expect(out.clipBlocks[0].level).toBe(1)
    expect(out.clipBlocks[0].text).toBe('Talk to [[People/Ada|Ada]] ^ref1')
    expect(out.clipBlocks[0].anchor).toBeUndefined()
  })
})
