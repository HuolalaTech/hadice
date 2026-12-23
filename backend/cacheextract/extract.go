package cacheextract

import (
	"fmt"
	"path"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"Hadice/backend/adb"
	"Hadice/backend/hdc"
)

const (
	maxFiles    = 80
	maxFileSize = 2 << 20
)

var packageNameRe = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9._]*$`)

// App 可选的目标应用。
type App struct {
	PackageName string `json:"packageName"`
	AppName     string `json:"appName"`
	Running     bool   `json:"running"`
}

// Result 一次提取结果。
type Result struct {
	Items   []Item   `json:"items"`
	Files   []string `json:"files"`
	Warning string   `json:"warning,omitempty"`
}

func ValidPackageName(name string) bool {
	return packageNameRe.MatchString(name)
}

func safeFileName(name string) bool {
	if name == "" || strings.Contains(name, "/") || strings.Contains(name, "..") {
		return false
	}
	return true
}

// ListApps 列出可尝试提取的应用。鸿蒙只列 Debug 签名包。
func ListApps(deviceID, platform string) ([]App, error) {
	if deviceID == "" {
		return nil, fmt.Errorf("未选择设备")
	}
	if platform == "android" {
		return listAndroidApps(deviceID)
	}
	return listHarmonyApps(deviceID)
}

func listAndroidApps(deviceID string) ([]App, error) {
	res, err := adb.GetAndroidAppList(deviceID)
	if err != nil {
		return nil, err
	}
	out := make([]App, 0)
	for _, a := range res.Apps {
		if a.IsSystemApp {
			continue
		}
		out = append(out, App{PackageName: a.PackageName, AppName: a.AppName, Running: a.IsRunning})
	}
	return out, nil
}

func listHarmonyApps(deviceID string) ([]App, error) {
	result, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "bm", "dump", "-g"}, 15*time.Second)
	if err != nil {
		return nil, fmt.Errorf("读取 Debug 应用列表失败: %w", err)
	}
	if result != nil && !result.Success && strings.TrimSpace(result.Output) == "" {
		return nil, fmt.Errorf("读取 Debug 应用列表失败: %s", result.Error)
	}
	seen := map[string]bool{}
	out := make([]App, 0)
	output := ""
	if result != nil {
		output = result.Output
	}
	for _, line := range strings.Split(output, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "ID:") {
			continue
		}
		if strings.Contains(trimmed, ".") && !strings.HasPrefix(trimmed, "-") && ValidPackageName(trimmed) && !seen[trimmed] {
			seen[trimmed] = true
			out = append(out, App{PackageName: trimmed, AppName: trimmed})
		}
	}
	return out, nil
}

// Extract 从 Debug 应用沙箱读取 XML KV。
func Extract(deviceID, platform, packageName string) (*Result, error) {
	if deviceID == "" {
		return nil, fmt.Errorf("未选择设备")
	}
	if !ValidPackageName(packageName) {
		return nil, fmt.Errorf("包名不合法")
	}
	if platform == "android" {
		return extractAndroid(deviceID, packageName)
	}
	return extractHarmony(deviceID, packageName)
}

func extractAndroid(deviceID, pkg string) (*Result, error) {
	probe, err := adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "run-as", pkg, "id"}, 8*time.Second)
	if err != nil || probe == nil || !probe.Success || strings.Contains(strings.ToLower(probe.Output+probe.Error), "not debuggable") || strings.Contains(probe.Output, "run-as:") {
		msg := "该应用无法读取沙箱，请安装 Debug 包后再试"
		if probe != nil && probe.Output != "" {
			msg = msg + "（" + strings.TrimSpace(probe.Output) + "）"
		}
		return nil, fmt.Errorf("%s", msg)
	}

	ls, err := adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "run-as", pkg, "ls", "shared_prefs"}, 10*time.Second)
	if err != nil {
		return nil, fmt.Errorf("列出缓存文件失败: %w", err)
	}
	if ls == nil || strings.Contains(ls.Output, "No such file") {
		return &Result{Items: []Item{}, Files: []string{}, Warning: "未找到 shared_prefs 文件"}, nil
	}
	names := splitNames(ls.Output)
	if len(names) == 0 {
		return &Result{Items: []Item{}, Files: []string{}, Warning: "未找到 shared_prefs 文件"}, nil
	}
	paths := make([]string, 0, len(names))
	for _, name := range names {
		paths = append(paths, "shared_prefs/"+name)
	}
	return collectFiles(paths, func(p string) (string, error) {
		r, e := adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "run-as", pkg, "cat", p}, 10*time.Second)
		if e != nil {
			return "", e
		}
		if r == nil {
			return "", fmt.Errorf("空结果")
		}
		return r.Output, nil
	})
}

func extractHarmony(deviceID, bundle string) (*Result, error) {
	findOut, err := hdc.ExecuteHdcWithTimeout([]string{
		"-t", deviceID, "shell", "-b", bundle,
		"find", "data/storage/el2/base", "-type", "f",
	}, 20*time.Second)
	if err != nil {
		msg := "无法进入应用沙箱。请确认是 Debug 签名包，并先打开该应用"
		if findOut != nil && findOut.Output != "" {
			msg = msg + "（" + strings.TrimSpace(findOut.Output) + "）"
		}
		return nil, fmt.Errorf("%s", msg)
	}
	paths := filterHarmonyKVFiles(findOut.Output)
	if len(paths) == 0 {
		// ponytail: 部分版本 find 不可用，退回列 preferences 目录
		paths = listHarmonyPrefDirs(deviceID, bundle)
	}
	if len(paths) == 0 {
		return &Result{Items: []Item{}, Files: []string{}, Warning: "未找到 Preferences 文件。请先打开应用并操作一次相关功能"}, nil
	}
	return collectFiles(paths, func(p string) (string, error) {
		r, e := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "-b", bundle, "cat", p}, 10*time.Second)
		if e != nil {
			return "", e
		}
		if r == nil {
			return "", fmt.Errorf("空结果")
		}
		return r.Output, nil
	})
}

func listHarmonyPrefDirs(deviceID, bundle string) []string {
	dirs := []string{
		"data/storage/el2/base/preferences",
		"data/storage/el2/base/haps/entry/preferences",
	}
	var out []string
	for _, dir := range dirs {
		r, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "-b", bundle, "ls", dir}, 8*time.Second)
		if err != nil || r == nil {
			continue
		}
		for _, name := range splitNames(r.Output) {
			out = append(out, dir+"/"+name)
		}
	}
	return out
}

func filterHarmonyKVFiles(output string) []string {
	var out []string
	for _, line := range strings.Split(output, "\n") {
		p := strings.TrimSpace(line)
		p = strings.TrimPrefix(p, "./")
		if p == "" || strings.Contains(p, " ") && !strings.Contains(p, "/") {
			continue
		}
		if strings.Contains(p, "[Fail]") || strings.HasPrefix(p, "error") {
			continue
		}
		lower := strings.ToLower(p)
		if strings.Contains(lower, "/preferences/") || strings.HasSuffix(lower, ".xml") {
			if strings.HasSuffix(lower, ".db") || strings.HasSuffix(lower, ".png") {
				continue
			}
			out = append(out, p)
		}
	}
	return out
}

func splitNames(output string) []string {
	var names []string
	for _, line := range strings.Split(output, "\n") {
		for _, part := range strings.Fields(line) {
			if part == "." || part == ".." {
				continue
			}
			if strings.Contains(part, "No such") || strings.Contains(part, "Permission") {
				continue
			}
			if safeFileName(part) {
				names = append(names, part)
			}
		}
	}
	return names
}

func collectFiles(paths []string, read func(string) (string, error)) (*Result, error) {
	res := &Result{Items: []Item{}, Files: []string{}}
	n := 0
	for _, p := range paths {
		if n >= maxFiles {
			res.Warning = fmt.Sprintf("文件较多，仅读取前 %d 个", maxFiles)
			break
		}
		if strings.Contains(p, "..") {
			continue
		}
		base := path.Base(p)
		if !strings.Contains(p, "/") && !safeFileName(base) {
			continue
		}
		body, err := read(p)
		if err != nil || body == "" {
			continue
		}
		if len(body) > maxFileSize || !utf8.ValidString(body) {
			continue
		}
		if !strings.Contains(body, "<") {
			continue
		}
		items := ParseKVXML(base, []byte(body))
		if len(items) == 0 {
			continue
		}
		for i := range items {
			items[i].Path = p
		}
		res.Files = append(res.Files, p)
		res.Items = append(res.Items, items...)
		n++
	}
	if len(res.Items) == 0 && res.Warning == "" {
		res.Warning = "读到文件但没有可解析的 KV（可能尚未落盘或不是 XML）"
	}
	return res, nil
}
