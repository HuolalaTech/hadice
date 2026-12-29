import assert from 'node:assert/strict'
import { decideClipboardSync, pickAndroidClipboardDevice } from './clipboard-sync'

const seed = decideClipboardSync('pc', 'phone', { lastHost: '', lastDevice: '', seeded: false })
assert.equal(seed.type, 'none')
assert.deepEqual(seed.next, { lastHost: 'pc', lastDevice: 'phone', seeded: true })

const toDevice = decideClipboardSync('new-pc', 'phone', { lastHost: 'pc', lastDevice: 'phone', seeded: true })
assert.equal(toDevice.type, 'toDevice')
if (toDevice.type === 'toDevice') assert.equal(toDevice.text, 'new-pc')

const toHost = decideClipboardSync('pc', 'new-phone', { lastHost: 'pc', lastDevice: 'phone', seeded: true })
assert.equal(toHost.type, 'toHost')
if (toHost.type === 'toHost') assert.equal(toHost.text, 'new-phone')

const same = decideClipboardSync('pc', 'pc', { lastHost: 'pc', lastDevice: 'pc', seeded: true })
assert.equal(same.type, 'none')

const emptyHost = decideClipboardSync('', 'phone', { lastHost: 'pc', lastDevice: 'phone', seeded: true })
assert.equal(emptyHost.type, 'none')

const android = { connectKey: 'a1', platform: 'android', status: 'Connected' }
const harmony = { connectKey: 'h1', platform: 'harmonyos', status: 'Connected' }
assert.equal(pickAndroidClipboardDevice(android, [android, harmony])?.connectKey, 'a1')
assert.equal(pickAndroidClipboardDevice(harmony, [android, harmony])?.connectKey, 'a1')
assert.equal(pickAndroidClipboardDevice(harmony, [harmony]), null)

console.log('clipboard-sync selfcheck ok')
