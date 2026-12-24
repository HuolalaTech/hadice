import assert from 'node:assert/strict'
import {
  ACCENT_LABELS,
  APP_ACCENTS,
  APP_MODES,
  isDarkTheme,
  migrateLegacyTheme,
  MODE_LABELS,
  parseAppAccent,
  parseAppMode
} from './theme'

assert.deepEqual([...APP_MODES], ['dark', 'light'])
assert.deepEqual(
  [...APP_ACCENTS],
  ['default', 'ocean', 'violet', 'emerald', 'teal', 'amber', 'coral', 'rose', 'graphite']
)
assert.equal(parseAppMode('light'), 'light')
assert.equal(parseAppMode('nope'), 'dark')
assert.equal(parseAppAccent('violet'), 'violet')
assert.equal(parseAppAccent('forest'), 'default')
assert.equal(parseAppAccent('default'), 'default')
assert.equal(isDarkTheme('light'), false)
assert.equal(isDarkTheme('dark'), true)
assert.deepEqual(migrateLegacyTheme('light'), { mode: 'light', accent: 'default' })
assert.deepEqual(migrateLegacyTheme('dark'), { mode: 'dark', accent: 'default' })
assert.deepEqual(migrateLegacyTheme('forest'), { mode: 'dark', accent: 'emerald' })
assert.deepEqual(migrateLegacyTheme('ocean'), { mode: 'dark', accent: 'ocean' })
assert.equal(MODE_LABELS.dark, '暗色')
assert.equal(ACCENT_LABELS.default, '默认')
assert.equal(ACCENT_LABELS.rose, '樱粉')

console.log('theme.selfcheck: ok')
