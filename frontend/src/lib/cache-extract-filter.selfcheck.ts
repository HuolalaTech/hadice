import assert from 'node:assert/strict'
import { filterCacheItems, formatCacheJsonValue, indexCacheItems, previewCacheValue } from './cache-extract-filter'

const indexed = indexCacheItems([
  { store: 'b.xml', key: 'zeta', value: 'Hello' },
  { store: 'a.xml', key: 'alpha', value: 'World' },
  { store: 'a.xml', key: 'beta', value: 'zzz' },
])
assert.deepEqual(
  indexed.map((it) => it.key),
  ['alpha', 'beta', 'zeta']
)
assert.equal(filterCacheItems(indexed, 'WORLD').length, 1)
assert.equal(filterCacheItems(indexed, 'a.xml').length, 2)
assert.equal(filterCacheItems(indexed, '  ').length, 3)
assert.equal(previewCacheValue('abc', 10), 'abc')
assert.equal(previewCacheValue('abcdefghijk', 4), 'abcd…')
assert.equal(formatCacheJsonValue('{"a":1}'), '{\n  "a": 1\n}')
assert.equal(formatCacheJsonValue('[1,2]'), '[\n  1,\n  2\n]')
assert.equal(formatCacheJsonValue('"{\\"a\\":1}"'), '{\n  "a": 1\n}')
assert.equal(formatCacheJsonValue('123'), null)
assert.equal(formatCacheJsonValue('hello'), null)
assert.equal(formatCacheJsonValue('{bad'), null)

console.log('cache-extract-filter.selfcheck: ok')
