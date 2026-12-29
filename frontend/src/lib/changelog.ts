import changelogMd from '../../../CHANGELOG.md?raw'

export interface ChangelogSection {
  title: string
  items: string[]
}

export interface ChangelogRelease {
  version: string
  date: string
  sections: ChangelogSection[]
}

function plain(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim()
}

/** 解析仓库 CHANGELOG.md：按 ## [版本] 分段，列表项去掉加粗和反引号 */
export function parseChangelog(md: string): ChangelogRelease[] {
  const releases: ChangelogRelease[] = []
  let cur: ChangelogRelease | null = null
  let section: ChangelogSection | null = null
  const pushSection = (): void => {
    if (cur && section && (section.title || section.items.length)) cur.sections.push(section)
    section = null
  }
  for (const raw of md.split('\n')) {
    const line = raw.trimEnd()
    const head = /^## \[([^\]]+)\](?:\s+-\s+(\S+))?/.exec(line)
    if (head) {
      pushSection()
      if (cur) releases.push(cur)
      cur = { version: head[1], date: head[2] ?? '', sections: [] }
      continue
    }
    if (!cur) continue
    if (/^\[.+\]:\s+https?:\/\//.test(line.trim())) continue
    const sec = /^###\s+(.+)/.exec(line)
    if (sec) {
      pushSection()
      section = { title: plain(sec[1]), items: [] }
      continue
    }
    const item = /^\s*[-*]\s+(.+)/.exec(line)
    if (item) {
      if (!section) section = { title: '', items: [] }
      section.items.push(plain(item[1]))
      continue
    }
    const text = plain(line)
    if (text && !text.startsWith('#')) {
      if (!section) section = { title: '', items: [] }
      section.items.push(text)
    }
  }
  pushSection()
  if (cur) releases.push(cur)
  return releases
}

export const CHANGELOG_RELEASES = parseChangelog(changelogMd)
