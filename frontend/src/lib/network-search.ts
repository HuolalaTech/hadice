import { escapeRegexLiteral } from './network-url'

export interface SearchTextMatch {
  start: number
  end: number
  text: string
}

export interface HighlightSegment {
  text: string
  isMatch: boolean
}

/**
 * 将搜索输入拆分为多个关键词（普通模式下按空白、英文逗号、中文逗号、竖线分隔，取并集）。
 * 正则模式下保留原始表达式（正则原生支持 `a|b` 并集）。
 */
export function parseSearchTerms(query: string, isRegexMode: boolean): string[] {
  const trimmed = query.trim()
  if (!trimmed) return []
  if (isRegexMode) return [trimmed]

  const seen = new Set<string>()
  const terms: string[] = []
  for (const raw of trimmed.split(/[\s,，|]+/)) {
    if (!raw) continue
    const key = raw.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    terms.push(raw)
  }
  return terms
}

/**
 * 构建用于匹配/高亮的并集正则表达式。
 * 普通模式下将多个关键词按长度降序拼接为 `term1|term2`（忽略大小写）；
 * 正则模式下直接编译用户输入。
 */
export function buildSearchRegex(query: string, isRegexMode: boolean): RegExp | null {
  const terms = parseSearchTerms(query, isRegexMode)
  if (terms.length === 0) return null

  try {
    if (isRegexMode) {
      return new RegExp(terms[0], 'gi')
    }
    const sorted = [...terms].sort((a, b) => b.length - a.length)
    return new RegExp(sorted.map(escapeRegexLiteral).join('|'), 'gi')
  } catch {
    return null
  }
}

/**
 * 在文本中查找所有匹配片段（支持多关键字并集和正则，自动防止零宽匹配死循环）。
 */
export function findSearchMatches(text: string, regex: RegExp | null): SearchTextMatch[] {
  if (!regex || !text) return []
  const result: SearchTextMatch[] = []
  regex.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1
      if (regex.lastIndex > text.length) break
      continue
    }
    result.push({
      start: match.index,
      end: match.index + match[0].length,
      text: match[0]
    })
  }
  return result
}

/**
 * 将文本按所有命中片段切分为高亮段，供列表和详情组件复用。
 */
export function splitTextForHighlight(
  text: string,
  query: string,
  isRegexMode: boolean
): HighlightSegment[] | null {
  const regex = buildSearchRegex(query, isRegexMode)
  if (!regex || !text) return null

  const matches = findSearchMatches(text, regex)
  if (matches.length === 0) return null

  const parts: HighlightSegment[] = []
  let lastIndex = 0
  for (const m of matches) {
    if (m.start > lastIndex) {
      parts.push({ text: text.substring(lastIndex, m.start), isMatch: false })
    }
    parts.push({ text: m.text, isMatch: true })
    lastIndex = m.end
  }
  if (lastIndex < text.length) {
    parts.push({ text: text.substring(lastIndex), isMatch: false })
  }
  return parts
}

/**
 * 判断一组候选字段中是否命中任意搜索关键词（并集）。
 */
export function matchesAnySearchTerm(values: string[], query: string): boolean {
  const terms = parseSearchTerms(query, false)
  if (terms.length === 0) return true
  const lowerTerms = terms.map((t) => t.toLowerCase())
  return values.some((value) => {
    const lower = value.toLowerCase()
    return lowerTerms.some((term) => lower.includes(term))
  })
}
