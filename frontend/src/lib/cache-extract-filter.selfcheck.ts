import assert from 'node:assert/strict'
import { cacheItemId, canEditCacheItem, filterCacheItems, formatCacheJsonForEdit, formatCacheJsonValue, indexCacheItems, previewCacheValue, restoreCacheJsonValue } from './cache-extract-filter'

const indexed = indexCacheItems([
  { store: 'b.xml', path: 'shared_prefs/b.xml', key: 'zeta', value: 'Hello', kind: 'string' },
  { store: 'a.xml', path: 'shared_prefs/a.xml', key: 'alpha', value: 'World', kind: 'string' },
  { store: 'a.xml', path: 'shared_prefs/a.xml', key: 'beta', value: 'zzz', kind: 'int' },
])
assert.equal(cacheItemId(indexed[0]), 'shared_prefs/a.xml:alpha')
assert.equal(canEditCacheItem('string'), true)
assert.equal(canEditCacheItem('set'), false)
assert.deepEqual(
  indexed.map((it) => it.key),
  ['alpha', 'beta', 'zeta']
)
assert.equal(filterCacheItems(indexed, 'WORLD').length, 1)
assert.equal(filterCacheItems(indexed, 'a.xml').length, 2)
assert.equal(filterCacheItems(indexed, '  ').length, 3)
assert.equal(filterCacheItems(indexed, 'alpha zeta').length, 2)
assert.equal(filterCacheItems(indexed, 'Hello,zzz').length, 2)
assert.equal(filterCacheItems(indexed, 'alpha|zzz').length, 2)
assert.equal(previewCacheValue('abc', 10), 'abc')
assert.equal(previewCacheValue('abcdefghijk', 4), 'abcd…')
assert.equal(formatCacheJsonValue('{"a":1}'), '{\n  "a": 1\n}')
assert.equal(formatCacheJsonValue('[1,2]'), '[\n  1,\n  2\n]')
assert.equal(formatCacheJsonValue('"{\\"a\\":1}"'), '{\n  "a": 1\n}')
assert.equal(formatCacheJsonValue('123'), null)
assert.equal(formatCacheJsonValue('hello'), null)
assert.equal(formatCacheJsonValue('{bad'), null)
assert.equal(formatCacheJsonForEdit('{"a":1}'), '{\n  "a": 1\n}')
assert.equal(formatCacheJsonForEdit('hello'), 'hello')
assert.equal(restoreCacheJsonValue('{"a":1}', '{\n  "a": 2\n}'), '{"a":2}')
assert.equal(restoreCacheJsonValue('"{\\"a\\":1}"', '{\n  "a": 2\n}'), '"{\\"a\\":2}"')
assert.equal(restoreCacheJsonValue('hello', 'world'), 'world')

console.log('cache-extract-filter.selfcheck: ok')
