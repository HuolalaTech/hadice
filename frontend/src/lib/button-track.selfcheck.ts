import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  isButtonId,
  readStandaloneState,
  resolveTrackMenu,
  trackMenuLabel
} from './button-track'

assert.equal(isButtonId('start-capture'), true)
assert.equal(isButtonId('refresh'), true)
assert.equal(isButtonId('StartCapture'), false)
assert.equal(isButtonId('start_capture'), false)
assert.equal(trackMenuLabel('network-capture'), '鸿蒙抓包')
assert.equal(trackMenuLabel('header'), '顶栏')
assert.equal(trackMenuLabel('web-peek-viewer'), '网页看看')
assert.deepEqual(readStandaloneState('?standalone=1&page=screenshot'), {
  standalone: true,
  page: 'screenshot'
})

const standaloneMenu = resolveTrackMenu(null, '?standalone=1&page=screenshot', 'device-overview')
assert.equal(standaloneMenu.menu_id, 'screenshot')
assert.equal(standaloneMenu.menu_label, '投屏截屏')
assert.equal(standaloneMenu.is_standalone, true)

const mainMenu = resolveTrackMenu(null, '', 'cache-extract')
assert.equal(mainMenu.menu_id, 'cache-extract')
assert.equal(mainMenu.menu_label, '缓存提取')
assert.equal(mainMenu.is_standalone, false)

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const missing: string[] = []

function parseOpenTag(text: string, start: number): number {
  let quote: string | null = null
  let brace = 0
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\') {
        i++
        continue
      }
      if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c
      continue
    }
    if (c === '{') brace++
    else if (c === '}') brace = Math.max(0, brace - 1)
    else if (c === '>' && brace === 0) return i
  }
  return -1
}

function walk(dir: string): void {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    const stat = fs.statSync(full)
    if (stat.isDirectory()) {
      walk(full)
      continue
    }
    if (!name.endsWith('.tsx')) continue
    const text = fs.readFileSync(full, 'utf8')
    const re = /<(Button|button)\b/g
    let match: RegExpExecArray | null
    while ((match = re.exec(text))) {
      const end = parseOpenTag(text, match.index)
      const tag = end >= 0 ? text.slice(match.index, end + 1) : ''
      if (!/\bdata-button-id=/.test(tag) || !/\bdata-button-label=/.test(tag)) {
        const line = text.slice(0, match.index).split('\n').length
        missing.push(`${path.relative(srcRoot, full)}:${line}`)
      }
    }
  }
}

walk(srcRoot)
assert.equal(missing.length, 0, `buttons missing track attrs:\n${missing.join('\n')}`)

const dialog = fs.readFileSync(path.join(srcRoot, 'components/ui/dialog.tsx'), 'utf8')
assert.match(dialog, /data-button-id="close"/)
assert.match(dialog, /data-button-label="关闭"/)

const footer = fs.readFileSync(path.join(srcRoot, 'components/layout/Footer.tsx'), 'utf8')
assert.match(footer, /data-button-id="open-theme-menu"/)
assert.match(footer, /data-button-label="切换主题"/)
assert.match(footer, /data-button-id=\{`switch-mode-\$\{id\}`\}/)
assert.match(footer, /data-button-id=\{`switch-accent-\$\{id\}`\}/)
assert.match(footer, /data-track-menu="footer"/)

console.log('button-track.selfcheck: ok')
