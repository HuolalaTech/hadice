package backend

import "Hadice/backend/cacheextract"

// ListCacheExtractApps 列出可提取缓存的应用。鸿蒙仅 Debug 签名包；安卓为第三方应用。
func (a *App) ListCacheExtractApps(deviceId string, platform string) ([]cacheextract.App, error) {
	return cacheextract.ListApps(deviceId, platform)
}

// ExtractDeviceCache 从目标应用沙箱读取 XML KV（Preferences / shared_prefs）。
func (a *App) ExtractDeviceCache(deviceId string, platform string, packageName string) (*cacheextract.Result, error) {
	return cacheextract.Extract(deviceId, platform, packageName)
}

// UpdateDeviceCacheKey 改一条 XML KV。写回前会停止目标应用。
func (a *App) UpdateDeviceCacheKey(deviceId string, platform string, packageName string, filePath string, key string, value string) error {
	return cacheextract.UpdateKey(deviceId, platform, packageName, filePath, key, value)
}

// DeleteDeviceCacheKeys 删除一条或多条 XML KV。写回前会停止目标应用。
func (a *App) DeleteDeviceCacheKeys(deviceId string, platform string, packageName string, targets []cacheextract.KeyRef) error {
	return cacheextract.DeleteKeys(deviceId, platform, packageName, targets)
}
