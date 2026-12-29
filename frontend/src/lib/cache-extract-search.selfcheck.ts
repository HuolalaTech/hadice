import assert from 'node:assert/strict'
import {
  CACHE_EXTRACT_SEARCH_HISTORY_KEY,
  CACHE_EXTRACT_SEARCH_HISTORY_MAX,
  deviceSearchKey,
  normalizeSearchHistory,
  pushSearchHistory,
} from './cache-extract-search'

assert.deepEqual(normalizeSearchHistory([' a ', 'a', '', 1, 'b']), ['a', 'b'])
assert.deepEqual(pushSearchHistory([], 'foo'), ['foo'])
assert.deepEqual(pushSearchHistory(['foo'], 'bar'), ['bar', 'foo'])
assert.deepEqual(pushSearchHistory(['foo', 'bar'], 'foo'), ['foo', 'bar'])
assert.deepEqual(pushSearchHistory(['foo'], '  '), ['foo'])

const many = Array.from({ length: CACHE_EXTRACT_SEARCH_HISTORY_MAX + 3 }, (_, i) => `k${i}`)
const capped = pushSearchHistory(many.slice(1), many[0])
assert.equal(capped.length, CACHE_EXTRACT_SEARCH_HISTORY_MAX)
assert.equal(capped[0], many[0])
assert.equal(deviceSearchKey(CACHE_EXTRACT_SEARCH_HISTORY_KEY, 'dev-a'), 'cache-extract-search-history:dev-a')
assert.notEqual(
  deviceSearchKey(CACHE_EXTRACT_SEARCH_HISTORY_KEY, 'dev-a'),
  deviceSearchKey(CACHE_EXTRACT_SEARCH_HISTORY_KEY, 'dev-b')
)
assert.notEqual(
  deviceSearchKey(CACHE_EXTRACT_SEARCH_HISTORY_KEY, 'dev-a'),
  deviceSearchKey('app-sql-app-search-history', 'dev-a')
)

console.log('cache-extract-search.selfcheck: ok')
