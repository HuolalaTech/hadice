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
