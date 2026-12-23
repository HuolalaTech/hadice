/** 多机演示最多同时投屏台数 */
export const MAX_DEMO_DEVICES = 3

/** 勾选/取消一台；满员时忽略新勾选 */
export function toggleDemoDeviceKeys(
  keys: string[],
  key: string,
  max: number = MAX_DEMO_DEVICES,
): string[] {
  if (keys.includes(key)) return keys.filter((k) => k !== key)
  if (keys.length >= max) return keys
  return [...keys, key]
}

/** 去掉已断开的设备，保持原勾选顺序 */
export function pruneDemoDeviceKeys(keys: string[], connectedKeys: string[]): string[] {
  const live = new Set(connectedKeys)
  return keys.filter((k) => live.has(k))
}
