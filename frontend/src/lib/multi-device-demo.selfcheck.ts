import assert from 'node:assert/strict'
import { MAX_DEMO_DEVICES, pruneDemoDeviceKeys, toggleDemoDeviceKeys } from './multi-device-demo'

assert.equal(MAX_DEMO_DEVICES, 3)
assert.deepEqual(toggleDemoDeviceKeys([], 'a'), ['a'])
assert.deepEqual(toggleDemoDeviceKeys(['a'], 'b'), ['a', 'b'])
assert.deepEqual(toggleDemoDeviceKeys(['a', 'b'], 'a'), ['b'])
assert.deepEqual(toggleDemoDeviceKeys(['a', 'b', 'c'], 'd'), ['a', 'b', 'c'])
assert.deepEqual(toggleDemoDeviceKeys(['a', 'b', 'c'], 'b'), ['a', 'c'])
assert.deepEqual(pruneDemoDeviceKeys(['a', 'b', 'c'], ['c', 'a']), ['a', 'c'])
assert.deepEqual(pruneDemoDeviceKeys(['a'], []), [])

console.log('multi-device-demo.selfcheck: ok')
