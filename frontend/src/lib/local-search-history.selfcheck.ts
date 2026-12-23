import assert from 'node:assert/strict'
import {
  LOCAL_SEARCH_HISTORY_MAX,
  normalizeSearchHistory,
  pushSearchHistory,
  searchHistoryStorageKey,
} from './local-search-history'

assert.deepEqual(normalizeSearchHistory([' a ', 'a', '', 1, 'b']), ['a', 'b'])
assert.deepEqual(pushSearchHistory([], 'foo'), ['foo'])
assert.deepEqual(pushSearchHistory(['foo'], 'bar'), ['bar', 'foo'])
assert.deepEqual(pushSearchHistory(['foo', 'bar'], 'foo'), ['foo', 'bar'])
assert.deepEqual(pushSearchHistory(['foo'], '  '), ['foo'])

const many = Array.from({ length: LOCAL_SEARCH_HISTORY_MAX + 3 }, (_, i) => `k${i}`)
const capped = pushSearchHistory(many.slice(1), many[0])
assert.equal(capped.length, LOCAL_SEARCH_HISTORY_MAX)
assert.equal(capped[0], many[0])
assert.equal(
  searchHistoryStorageKey('network-request-search-history', 'dev-a'),
  'network-request-search-history:dev-a'
)
assert.notEqual(
  searchHistoryStorageKey('network-request-search-history', 'dev-a'),
  searchHistoryStorageKey('network-request-search-history', 'dev-b')
)

console.log('local-search-history.selfcheck: ok')
