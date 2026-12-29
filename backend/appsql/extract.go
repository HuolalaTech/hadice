package appsql

import (
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"time"

	"Hadice/backend/adb"
	"Hadice/backend/cacheextract"
	"Hadice/backend/hdc"
)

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
		snap.Warning = "未找到 .db 文件。请确认是 Debug 包，并先打开该应用"
	}
	return snap, nil
}

func pullAndroid(deviceID, pkg, dir string) ([]DBFile, error) {
	probe, err := adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "run-as", pkg, "id"}, 8*time.Second)
	if err != nil || probe == nil || !probe.Success || strings.Contains(strings.ToLower(probe.Output+probe.Error), "not debuggable") || strings.Contains(probe.Output, "run-as:") {
		return nil, fmt.Errorf("该应用无法读取沙箱，请安装 Debug 包后再试")
	}
	ls, err := adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "run-as", pkg, "ls", "databases"}, 10*time.Second)
	if err != nil {
		return nil, fmt.Errorf("列出数据库失败: %w", err)
	}
	if ls == nil || strings.Contains(ls.Output, "No such file") {
		return []DBFile{}, nil
	}
	names := splitNames(ls.Output)
	var files []DBFile
	for _, name := range names {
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
	findOut, err := hdc.ExecuteHdcWithTimeout([]string{
		"-t", deviceID, "shell", "-b", bundle,
		"find", "data/storage/el2/base", "-type", "f",
	}, 20*time.Second)
	if err != nil {
		return nil, fmt.Errorf("无法进入应用沙箱。请确认是 Debug 签名包，并先打开该应用")
	}
	output := ""
	if findOut != nil {
		output = findOut.Output
	}
	var files []DBFile
	seen := map[string]bool{}
	for _, line := range strings.Split(output, "\n") {
		p := strings.TrimSpace(strings.TrimPrefix(line, "./"))
		if p == "" || strings.Contains(p, "..") {
			continue
		}
		name := path.Base(p)
		if isSidecarName(name) || seen[name] {
			continue
		}
		local := filepath.Join(dir, name)
		if err := pullHarmonyFile(deviceID, bundle, p, local); err != nil {
			continue
		}
		info, err := os.Stat(local)
		if err != nil || !sqliteHeaderOK(local) || info.Size() > maxDBSize {
			_ = os.Remove(local)
			continue
		}
		wal := pullSidecars(func(extra, dest string) error {
			remote := path.Join(path.Dir(p), extra)
			if path.Dir(p) == "." {
				remote = extra
			}
			return pullHarmonyFile(deviceID, bundle, remote, dest)
		}, dir, name)
		seen[name] = true
		files = append(files, DBFile{Name: name, Path: local, Size: info.Size(), Wal: wal})
	}
	return files, nil
}

func pullHarmonyFile(deviceID, bundle, remote, local string) error {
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
