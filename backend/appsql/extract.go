package appsql

import (
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"Hadice/backend/adb"
	"Hadice/backend/cacheextract"
	"Hadice/backend/hdc"
)

var pullStop atomic.Bool

func StopPull() { pullStop.Store(true) }

func pullStopped() error {
	if pullStop.Load() {
		return fmt.Errorf("已停止拉取")
	}
	return nil
}

const maxDBSize = 50 << 20

type DBFile struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Size int64  `json:"size"`
	Wal  bool   `json:"wal"`
}

type Snapshot struct {
	Dir     string   `json:"dir"`
	Files   []DBFile `json:"files"`
	Warning string   `json:"warning,omitempty"`
	Pulled  string   `json:"pulled"`
}

func ListApps(deviceID, platform string) ([]cacheextract.App, error) {
	return cacheextract.ListApps(deviceID, platform)
}

func PullSnapshot(deviceID, platform, packageName string) (*Snapshot, error) {
	if deviceID == "" {
		return nil, fmt.Errorf("未选择设备")
	}
	if !cacheextract.ValidPackageName(packageName) {
		return nil, fmt.Errorf("包名不合法")
	}
	dir, err := os.MkdirTemp("", "hadice-sql-*")
	if err != nil {
		return nil, err
	}
	pullStop.Store(false)
	defer pullStop.Store(false)
	var files []DBFile
	if platform == "android" {
		files, err = pullAndroid(deviceID, packageName, dir)
	} else {
		files, err = pullHarmony(deviceID, packageName, dir)
	}
	if err != nil {
		_ = os.RemoveAll(dir)
		return nil, err
	}
	snap := &Snapshot{Dir: dir, Files: files, Pulled: time.Now().Format("15:04:05")}
	if len(files) == 0 {
		snap.Warning = "未找到可读取的 SQLite 数据库。请确认是 Debug 包，并先打开该应用"
	}
	return snap, nil
}

func pullAndroid(deviceID, pkg, dir string) ([]DBFile, error) {
	probe, err := adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "run-as", pkg, "id"}, 8*time.Second)
	if err != nil || probe == nil || !probe.Success || strings.Contains(strings.ToLower(probe.Output+probe.Error), "not debuggable") || strings.Contains(probe.Output, "run-as:") {
		return nil, fmt.Errorf("该应用无法读取沙箱，请安装 Debug 包后再试")
	}
	ls, err := adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "run-as", pkg, "ls", "databases"}, 10*time.Second)
	lsText := ""
	if ls != nil {
		lsText = ls.Output + ls.Error
	}
	if strings.Contains(lsText, "No such file") {
		return []DBFile{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("列出数据库失败: %w", err)
	}
	if ls == nil {
		return []DBFile{}, nil
	}
	names := splitNames(ls.Output)
	var files []DBFile
	for _, name := range names {
		if err := pullStopped(); err != nil {
			return nil, err
		}
		if isSidecarName(name) {
			continue
		}
		local := filepath.Join(dir, name)
		if err := pullAndroidFile(deviceID, pkg, "databases/"+name, local); err != nil {
			continue
		}
		info, err := os.Stat(local)
		if err != nil || !sqliteHeaderOK(local) {
			_ = os.Remove(local)
			continue
		}
		if info.Size() > maxDBSize {
			_ = os.Remove(local)
			continue
		}
		wal := pullSidecars(func(extra, dest string) error {
			return pullAndroidFile(deviceID, pkg, "databases/"+extra, dest)
		}, dir, name)
		files = append(files, DBFile{Name: name, Path: local, Size: info.Size(), Wal: wal})
	}
	return files, nil
}

func pullAndroidFile(deviceID, pkg, remote, local string) error {
	if err := adb.EnsureAdbExecutable(); err != nil {
		return err
	}
	cmd := exec.Command(adb.GetAdbPath(), "-s", deviceID, "exec-out", "run-as", pkg, "cat", remote)
	out, err := cmd.Output()
	if err != nil || !androidPullOK(out) {
		return fmt.Errorf("读取失败")
	}
	return os.WriteFile(local, out, 0644)
}

func pullHarmony(deviceID, bundle, dir string) ([]DBFile, error) {
	paths, err := harmonyDBPaths(deviceID, bundle)
	if err != nil {
		return nil, err
	}
	var files []DBFile
	for _, p := range paths {
		if err := pullStopped(); err != nil {
			return nil, err
		}
		localName := harmonyLocalName(p)
		local := filepath.Join(dir, localName)
		if err := pullHarmonyFile(deviceID, bundle, p, local); err != nil {
			continue
		}
		info, err := os.Stat(local)
		if err != nil || !sqliteHeaderOK(local) || info.Size() > maxDBSize {
			_ = os.Remove(local)
			continue
		}
		wal := pullHarmonySidecars(deviceID, bundle, p, dir, localName)
		files = append(files, DBFile{
			Name: strings.TrimPrefix(p, "data/storage/el2/"),
			Path: local,
			Size: info.Size(),
			Wal:  wal,
		})
	}
	return files, nil
}

func harmonyDBPaths(deviceID, bundle string) ([]string, error) {
	var lines []string
	entered := false
	for _, args := range [][]string{
		{"find", "data/storage/el2/database", "-type", "f"},
		{"find", "data/storage/el2/base", "-type", "f", "-name", "*.db"},
		{"find", "data/storage/el2/base", "-type", "f", "-name", "*.sqlite"},
		{"find", "data/storage/el2/base", "-type", "f", "-name", "*.sqlite3"},
	} {
		cmd := append([]string{"-t", deviceID, "shell", "-b", bundle}, args...)
		if err := pullStopped(); err != nil {
			return nil, err
		}
		out, err := hdc.ExecuteHdcWithTimeout(cmd, 20*time.Second)
		if out != nil && strings.Contains(out.Output, "data/storage/") {
			entered = true
			lines = append(lines, strings.Split(out.Output, "\n")...)
			continue
		}
		if err == nil {
			entered = true
		}
	}
	if !entered {
		return nil, fmt.Errorf("无法进入应用沙箱。请确认是 Debug 签名包，并先打开该应用")
	}
	paths := filterHarmonyDBPaths(lines)
	if len(paths) == 0 {
		// ponytail: 部分版本 find 不可用，退回列 rdb 目录；升：再扫 haps 下 *.db
		paths = listHarmonyDBDirs(deviceID, bundle)
	}
	return paths, nil
}

func listHarmonyDBDirs(deviceID, bundle string) []string {
	dirs := []string{
		"data/storage/el2/database/rdb",
		"data/storage/el2/database/entry/rdb",
	}
	var lines []string
	for _, d := range dirs {
		r, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "-b", bundle, "ls", d}, 8*time.Second)
		if err != nil || r == nil {
			continue
		}
		for _, name := range splitNames(r.Output) {
			lines = append(lines, d+"/"+name)
		}
	}
	return filterHarmonyDBPaths(lines)
}

func filterHarmonyDBPaths(lines []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, line := range lines {
		p := strings.TrimSpace(strings.TrimPrefix(line, "./"))
		if !isHarmonyDBCandidate(p) || seen[p] {
			continue
		}
		seen[p] = true
		out = append(out, p)
	}
	return out
}

func isHarmonyDBCandidate(p string) bool {
	if p == "" || strings.Contains(p, "..") || strings.HasPrefix(p, "find:") || strings.Contains(p, "[Fail]") {
		return false
	}
	if !strings.HasPrefix(p, "data/storage/el2/") {
		return false
	}
	if strings.Contains(p, "/cache/") || strings.Contains(p, "/key/") || strings.Contains(p, "/lock/") {
		return false
	}
	name := path.Base(p)
	if isHarmonySidecarName(name) {
		return false
	}
	lower := strings.ToLower(name)
	if strings.HasSuffix(lower, ".db") || strings.HasSuffix(lower, ".sqlite") || strings.HasSuffix(lower, ".sqlite3") {
		return true
	}
	return strings.Contains(p, "/database/")
}

func isHarmonySidecarName(name string) bool {
	lower := strings.ToLower(name)
	return isSidecarName(name) || strings.HasSuffix(lower, "-dwr") || strings.HasSuffix(lower, "-compare")
}

func harmonyLocalName(p string) string {
	return strings.ReplaceAll(strings.TrimPrefix(p, "data/storage/el2/"), "/", "_")
}

func pullHarmonySidecars(deviceID, bundle, remote, dir, localName string) bool {
	wal := false
	for _, suf := range []string{"-wal", "-shm"} {
		dest := filepath.Join(dir, localName+suf)
		if err := pullHarmonyFile(deviceID, bundle, remote+suf, dest); err != nil {
			_ = os.Remove(dest)
			continue
		}
		if suf == "-wal" && walHeaderOK(dest) {
			wal = true
		} else if suf == "-wal" {
			_ = os.Remove(dest)
		}
	}
	return wal
}

func pullHarmonyFile(deviceID, bundle, remote, local string) error {
	if err := pullStopped(); err != nil {
		return err
	}
	tmp := fmt.Sprintf("/data/local/tmp/hadice-sql-%d-%s", time.Now().UnixNano(), path.Base(remote))
	defer func() {
		_, _ = hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "rm", "-f", tmp}, 5*time.Second)
	}()
	r, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "-b", bundle, "cp", remote, tmp}, 15*time.Second)
	if err != nil {
		return err
	}
	if r != nil && (strings.Contains(r.Output, "[Fail]") || strings.Contains(r.Output, "No such") || strings.Contains(r.Output, "Permission")) {
		return fmt.Errorf("复制数据库失败")
	}
	_, _ = hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "chmod", "644", tmp}, 5*time.Second)
	pulled, err := hdc.PullFileFromDevice(deviceID, tmp, local)
	if err != nil {
		return err
	}
	if pulled != nil && !pulled.Success {
		return fmt.Errorf("拉取数据库失败")
	}
	return nil
}

func isSidecarName(name string) bool {
	lower := strings.ToLower(name)
	return strings.HasSuffix(lower, "-wal") || strings.HasSuffix(lower, "-shm") || strings.HasSuffix(lower, "-journal")
}

func androidPullOK(out []byte) bool {
	if len(out) == 0 {
		return false
	}
	head := out
	if len(head) > 120 {
		head = head[:120]
	}
	text := string(head)
	return !strings.Contains(text, "No such file") && !strings.HasPrefix(text, "cat:") && !strings.Contains(text, "Permission denied")
}

func walHeaderOK(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	var magic [4]byte
	n, _ := f.Read(magic[:])
	if n < 4 {
		return false
	}
	return (magic[0] == 0x37 && magic[1] == 0x7f && magic[2] == 0x06 && (magic[3] == 0x82 || magic[3] == 0x83))
}

func pullSidecars(pull func(extra, dest string) error, dir, name string) bool {
	wal := false
	for _, extra := range []string{name + "-wal", name + "-shm"} {
		dest := filepath.Join(dir, extra)
		if err := pull(extra, dest); err != nil {
			_ = os.Remove(dest)
			continue
		}
		if extra == name+"-wal" && walHeaderOK(dest) {
			wal = true
		} else if extra == name+"-wal" {
			_ = os.Remove(dest)
		}
	}
	return wal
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
			if !strings.Contains(part, "/") && part != "" {
				names = append(names, part)
			}
		}
	}
	return names
}
