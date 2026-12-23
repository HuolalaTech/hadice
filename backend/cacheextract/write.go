package cacheextract

import (
	"fmt"
	"os"
	"path"
	"strings"
	"time"
	"unicode"

	"Hadice/backend/adb"
	"Hadice/backend/hdc"
)

// KeyRef 定位一条待删 KV。
type KeyRef struct {
	Path string `json:"path"`
	Key  string `json:"key"`
}

// UpdateKey 改一条 KV。写回前会停止目标应用。
func UpdateKey(deviceID, platform, packageName, filePath, key, value string) error {
	if key == "" {
		return fmt.Errorf("Key 不能为空")
	}
	if len(value) > maxFileSize {
		return fmt.Errorf("Value 过长")
	}
	return mutateFiles(deviceID, platform, packageName, map[string]fileMut{
		filePath: {updates: map[string]string{key: value}},
	})
}

// DeleteKeys 按文件分组删多条 Key。写回前会停止目标应用。
func DeleteKeys(deviceID, platform, packageName string, targets []KeyRef) error {
	if len(targets) == 0 {
		return fmt.Errorf("未选择要删除的项")
	}
	grouped := map[string]fileMut{}
	for _, t := range targets {
		if t.Key == "" {
			return fmt.Errorf("Key 不能为空")
		}
		m := grouped[t.Path]
		m.deletes = append(m.deletes, t.Key)
		grouped[t.Path] = m
	}
	return mutateFiles(deviceID, platform, packageName, grouped)
}

type fileMut struct {
	updates map[string]string
	deletes []string
}

func mutateFiles(deviceID, platform, packageName string, grouped map[string]fileMut) error {
	if deviceID == "" {
		return fmt.Errorf("未选择设备")
	}
	if !ValidPackageName(packageName) {
		return fmt.Errorf("包名不合法")
	}
	if len(grouped) == 0 {
		return fmt.Errorf("没有可写回的文件")
	}
	for filePath := range grouped {
		if !allowedWritePath(platform, filePath) {
			return fmt.Errorf("文件路径不合法")
		}
	}
	if err := probeSandbox(deviceID, platform, packageName); err != nil {
		return err
	}
	if err := forceStopApp(deviceID, platform, packageName); err != nil {
		return err
	}
	for filePath, mut := range grouped {
		body, err := readSandboxFile(deviceID, platform, packageName, filePath)
		if err != nil {
			return err
		}
		next, err := MutateKVXML([]byte(body), mut.updates, mut.deletes)
		if err != nil {
			return err
		}
		if err := writeSandboxFile(deviceID, platform, packageName, filePath, next); err != nil {
			return err
		}
		if err := verifyMutate(deviceID, platform, packageName, filePath, mut); err != nil {
			return err
		}
	}
	return nil
}

func allowedWritePath(platform, p string) bool {
	if p == "" || strings.Contains(p, "..") || strings.HasPrefix(p, "/") || strings.Contains(p, "\\") {
		return false
	}
	for _, r := range p {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '.' || r == '_' || r == '-' || r == '/' {
			continue
		}
		return false
	}
	if platform == "android" {
		name := strings.TrimPrefix(p, "shared_prefs/")
		return strings.HasPrefix(p, "shared_prefs/") && safeFileName(name) && !strings.Contains(name, "/")
	}
	lower := strings.ToLower(p)
	if strings.HasSuffix(lower, ".db") || strings.HasSuffix(lower, ".png") {
		return false
	}
	return strings.Contains(lower, "/preferences/") || strings.HasSuffix(lower, ".xml")
}

func probeSandbox(deviceID, platform, pkg string) error {
	if platform == "android" {
		probe, err := adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "run-as", pkg, "id"}, 8*time.Second)
		if err != nil || probe == nil || !probe.Success || strings.Contains(strings.ToLower(probe.Output+probe.Error), "not debuggable") || strings.Contains(probe.Output, "run-as:") {
			return fmt.Errorf("该应用无法写入沙箱，请安装 Debug 包后再试")
		}
		return nil
	}
	out, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "-b", pkg, "pwd"}, 8*time.Second)
	if err != nil || out == nil || strings.Contains(out.Output, "[Fail]") {
		return fmt.Errorf("无法进入应用沙箱。请确认是 Debug 签名包")
	}
	return nil
}

func forceStopApp(deviceID, platform, pkg string) error {
	if platform == "android" {
		_, err := adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "am", "force-stop", pkg}, 8*time.Second)
		if err != nil {
			return fmt.Errorf("停止应用失败: %w", err)
		}
		return nil
	}
	_, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "aa", "force-stop", pkg}, 8*time.Second)
	if err != nil {
		return fmt.Errorf("停止应用失败: %w", err)
	}
	return nil
}

func readSandboxFile(deviceID, platform, pkg, filePath string) (string, error) {
	var (
		out *string
		err error
	)
	if platform == "android" {
		r, e := adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "run-as", pkg, "cat", filePath}, 10*time.Second)
		err = e
		if r != nil {
			out = &r.Output
		}
	} else {
		r, e := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "-b", pkg, "cat", filePath}, 10*time.Second)
		err = e
		if r != nil {
			out = &r.Output
		}
	}
	if err != nil {
		return "", fmt.Errorf("读取缓存文件失败: %w", err)
	}
	if out == nil || strings.TrimSpace(*out) == "" {
		return "", fmt.Errorf("缓存文件为空或不存在")
	}
	return *out, nil
}

func writeSandboxFile(deviceID, platform, pkg, dest string, body []byte) error {
	tmp, err := os.CreateTemp("", "hadice-cache-*.xml")
	if err != nil {
		return err
	}
	local := tmp.Name()
	defer os.Remove(local)
	if _, err := tmp.Write(body); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}

	remote := fmt.Sprintf("/data/local/tmp/hadice-cache-%d.xml", time.Now().UnixNano())
	defer removeDeviceTmp(deviceID, platform, remote)

	if err := pushDeviceFile(deviceID, platform, local, remote); err != nil {
		return err
	}
	if platform == "android" {
		_, _ = adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "chmod", "644", remote}, 5*time.Second)
		r, err := adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "run-as", pkg, "cp", remote, dest}, 10*time.Second)
		if err != nil {
			return fmt.Errorf("写回缓存失败: %w", err)
		}
		if r != nil && (!r.Success || strings.Contains(strings.ToLower(r.Output+r.Error), "no such") || strings.Contains(r.Output, "Permission")) {
			return fmt.Errorf("写回缓存失败: %s", strings.TrimSpace(r.Output+" "+r.Error))
		}
		return nil
	}
	_, _ = hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "chmod", "644", remote}, 5*time.Second)
	r, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "-b", pkg, "cp", remote, dest}, 10*time.Second)
	if err != nil {
		return fmt.Errorf("写回缓存失败: %w", err)
	}
	if r != nil && (strings.Contains(r.Output, "[Fail]") || strings.Contains(r.Output, "No such") || strings.Contains(r.Output, "Permission")) {
		return fmt.Errorf("写回缓存失败: %s", strings.TrimSpace(r.Output))
	}
	return nil
}

func pushDeviceFile(deviceID, platform, local, remote string) error {
	if platform == "android" {
		r, err := adb.PushFileToDevice(deviceID, local, remote)
		if err != nil {
			return fmt.Errorf("推送缓存文件失败: %w", err)
		}
		if r != nil && !r.Success && !strings.Contains(r.Output, "file pushed") {
			return fmt.Errorf("推送缓存文件失败: %s", strings.TrimSpace(r.Output+" "+r.Error))
		}
		return nil
	}
	r, err := hdc.PushFileToDevice(deviceID, local, remote)
	if err != nil {
		return fmt.Errorf("推送缓存文件失败: %w", err)
	}
	if r != nil && !r.Success && !strings.Contains(r.Output, "FileTransfer finish") {
		return fmt.Errorf("推送缓存文件失败: %s", strings.TrimSpace(r.Output+" "+r.Error))
	}
	return nil
}

func removeDeviceTmp(deviceID, platform, remote string) {
	if platform == "android" {
		_, _ = adb.ExecuteAdbWithTimeout([]string{"-s", deviceID, "shell", "rm", "-f", remote}, 5*time.Second)
		return
	}
	_, _ = hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "rm", "-f", remote}, 5*time.Second)
}

func verifyMutate(deviceID, platform, pkg, filePath string, mut fileMut) error {
	body, err := readSandboxFile(deviceID, platform, pkg, filePath)
	if err != nil {
		return err
	}
	items := ParseKVXML(path.Base(filePath), []byte(body))
	got := map[string]string{}
	for _, it := range items {
		got[it.Key] = it.Value
	}
	for key, value := range mut.updates {
		if got[key] != value {
			return fmt.Errorf("写回后校验失败: %s", key)
		}
	}
	for _, key := range mut.deletes {
		if _, ok := got[key]; ok {
			return fmt.Errorf("删除后校验失败: %s", key)
		}
	}
	return nil
}
