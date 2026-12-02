import { stripFrontmatterFast } from './frontmatter'

/** Word count + reading time for a note (frontmatter and Markdown markers stripped). */
export function noteStats(text: string): { words: number; minutes: number } {
  const plain = stripFrontmatterFast(text)
    .replace(/^(?:`{3,}|~{3,})[\s\S]*?^(?:`{3,}|~{3,})\s*$/gm, ' ')
    .replace(/%%[\s\S]*?%%/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/!\[\[[^\]]*\]\]/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[([^\]|]+)(?:\\?\|([^\]]+))?\]\]/g, (_, n, a) => a || n)
    .replace(/[#>*_~`|-]/g, ' ')
  const words = (plain.match(/\S+/g) || []).length
  const minutes = Math.max(1, Math.round(words / 200))
  return { words, minutes }
}
