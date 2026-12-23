import assert from 'node:assert/strict'
import {
  favoritesStorageKey,
  normalizeFavorites,
  toggleFavoriteKey,
} from './cache-extract-favorites'

assert.deepEqual(normalizeFavorites([' a ', 'a', '', 1, 'b']), ['a', 'b'])
assert.deepEqual(toggleFavoriteKey([], 'token'), ['token'])
assert.deepEqual(toggleFavoriteKey(['token'], 'token'), [])
assert.deepEqual(toggleFavoriteKey(['a'], 'b'), ['a', 'b'])
assert.notEqual(favoritesStorageKey('dev-a'), favoritesStorageKey('dev-b'))

console.log('cache-extract-favorites.selfcheck: ok')
