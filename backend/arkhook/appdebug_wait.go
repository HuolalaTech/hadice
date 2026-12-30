package arkhook

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"Hadice/backend/hdc"
	"Hadice/backend/hiprofiler"
)

const appDebugWaitStateFileName = "arkhook-appdebug-wait.json"

var (
	// 可在单元测试中替换的底层依赖
	hdcExecFunc        = hdc.ExecuteHdcWithTimeout
	queryPidFunc       = hiprofiler.QueryPidByProcessName
	listHdcDevicesFunc = hdc.ListDevices

	appDebugWaitStatePath   string
	appDebugWaitDevices     = make(map[string]string)   // key: deviceID -> bundleName
	clearingAppDebugDevices = make(map[string]struct{}) // 防止并发重复执行 aa appdebug -c
)

// InitStateDir 初始化 ArkHook 持久化状态目录，并加载上次异常退出或断开时遗留的启动等待标记。
func InitStateDir(dir string) {
	if strings.TrimSpace(dir) == "" {
		return
	}
	statePath := filepath.Join(dir, appDebugWaitStateFileName)

	sessionsMutex.Lock()
	appDebugWaitStatePath = statePath
	loaded := loadAppDebugWaitStateLocked(statePath)
	for deviceID, bundleName := range loaded {
		if _, exists := appDebugWaitDevices[deviceID]; !exists {
			appDebugWaitDevices[deviceID] = bundleName
		}
	}
	count := len(appDebugWaitDevices)
	sessionsMutex.Unlock()

	if count > 0 {
		log.Printf("[ArkHook] 已加载 %d 条待清理的启动等待 Hook 记录", count)
	}
}

func loadAppDebugWaitStateLocked(path string) map[string]string {
	data, err := os.ReadFile(path)
	if err != nil {
		if !os.IsNotExist(err) {
			log.Printf("[ArkHook] 读取启动等待状态文件失败: %v", err)
		}
		return nil
	}
	var state map[string]string
	if err := json.Unmarshal(data, &state); err != nil {
		log.Printf("[ArkHook] 解析启动等待状态文件失败: %v", err)
		return nil
	}
	return state
}

func persistAppDebugWaitStateLocked() {
	if appDebugWaitStatePath == "" {
		return
	}
	if len(appDebugWaitDevices) == 0 {
		if err := os.Remove(appDebugWaitStatePath); err != nil && !os.IsNotExist(err) {
			log.Printf("[ArkHook] 删除启动等待状态文件失败: %v", err)
		}
		return
	}
	if err := os.MkdirAll(filepath.Dir(appDebugWaitStatePath), 0o755); err != nil {
		log.Printf("[ArkHook] 创建启动等待状态目录失败: %v", err)
		return
	}
	data, err := json.MarshalIndent(appDebugWaitDevices, "", "  ")
	if err != nil {
		log.Printf("[ArkHook] 序列化启动等待状态失败: %v", err)
		return
	}
	tmpPath := appDebugWaitStatePath + ".tmp"
	if err := os.WriteFile(tmpPath, data, 0o644); err != nil {
		log.Printf("[ArkHook] 写入启动等待状态临时文件失败: %v", err)
		return
	}
	if err := os.Rename(tmpPath, appDebugWaitStatePath); err != nil {
		log.Printf("[ArkHook] 替换启动等待状态文件失败: %v", err)
		_ = os.Remove(tmpPath)
	}
}

func isHdcTransportSuccess(res *hdc.HdcResult, err error) bool {
	if err != nil || res == nil || !res.Success {
		return false
	}
	return !strings.Contains(res.Output, "[Fail]")
}

func isAppDebugWaitTracked(deviceID string) bool {
	if deviceID == "" {
		return false
	}
	sessionsMutex.RLock()
	defer sessionsMutex.RUnlock()
	_, exists := appDebugWaitDevices[deviceID]
	return exists
}

func hasActiveWaitForLaunchLocked(deviceID string) bool {
	for _, s := range captureSessions {
		if s.DeviceID == deviceID && s.WaitForLaunch && s.running() {
			return true
		}
	}
	for _, w := range restartWatchers {
		if w.DeviceID == deviceID && w.WaitForLaunch {
			return true
		}
	}
	return false
}

func enableAppDebugWait(deviceID, bundleName string) error {
	if deviceID == "" || bundleName == "" {
		return fmt.Errorf("开启启动等待 Hook 需要有效的 deviceID 和 bundleName")
	}

	// 先持久化记录，避免命令执行后进程立即崩溃导致丢失清理标记
	sessionsMutex.Lock()
	prevBundle, hadPrev := appDebugWaitDevices[deviceID]
	appDebugWaitDevices[deviceID] = bundleName
	persistAppDebugWaitStateLocked()
	sessionsMutex.Unlock()

	res, err := hdcExecFunc([]string{"-t", deviceID, "shell", "aa", "appdebug", "-b", bundleName, "-p"}, 8*time.Second)
	succeeded := isHdcTransportSuccess(res, err) && (strings.Contains(res.Output, "successfully") || !strings.Contains(strings.ToLower(res.Output), "error:"))
	if !succeeded {
		// 非超时明确失败时回滚记录；超时情况下设备可能已生效，保留记录以便后续清理
		if !errors.Is(err, context.DeadlineExceeded) {
			sessionsMutex.Lock()
			if cur, ok := appDebugWaitDevices[deviceID]; ok && cur == bundleName {
				if hadPrev {
					appDebugWaitDevices[deviceID] = prevBundle
				} else {
					delete(appDebugWaitDevices, deviceID)
				}
				persistAppDebugWaitStateLocked()
			}
			sessionsMutex.Unlock()
		}
		if err != nil {
			return fmt.Errorf("设置 aa appdebug 失败: %w", err)
		}
		if res == nil {
			return fmt.Errorf("设置 aa appdebug 失败: 空响应")
		}
		return fmt.Errorf("设置 aa appdebug 失败: %s %s", strings.TrimSpace(res.Output), strings.TrimSpace(res.Error))
	}

	log.Printf("[ArkHook] 已开启启动等待 Hook (aa appdebug -b %s -p): device=%s", bundleName, deviceID)
	return nil
}

// clearAppDebugWaitForDevice 取消设备上的 aa appdebug 持久化等待状态。
// 当 force 为 false 时，仅对已记录过启用启动等待的设备执行；
// 当 force 为 true 时（如手动停止、非启动等待模式启动），无条件执行 aa appdebug -c。
// 只有在命令实际送达设备并成功执行后，才会从持久化记录中移除；若设备离线导致失败，将保留记录以便重连后自动清理。
func clearAppDebugWaitForDevice(deviceID string, force bool) bool {
	if deviceID == "" {
		return true
	}

	sessionsMutex.RLock()
	bundleName, exists := appDebugWaitDevices[deviceID]
	sessionsMutex.RUnlock()
	if !exists && !force {
		return true
	}

	res, err := hdcExecFunc([]string{"-t", deviceID, "shell", "aa", "appdebug", "-c"}, 5*time.Second)
	if !isHdcTransportSuccess(res, err) {
		out := ""
		if res != nil {
			out = strings.TrimSpace(res.Output)
		}
		log.Printf("[ArkHook] 取消 aa appdebug 失败（设备可能已断开，将在重连后自动重试）: device=%s, bundle=%s, output=%s, err=%v",
			deviceID, bundleName, out, err)
		return false
	}

	sessionsMutex.Lock()
	if _, stillExists := appDebugWaitDevices[deviceID]; stillExists {
		delete(appDebugWaitDevices, deviceID)
		persistAppDebugWaitStateLocked()
	}
	sessionsMutex.Unlock()

	log.Printf("[ArkHook] 已取消启动等待 Hook (aa appdebug -c): device=%s, bundle=%s", deviceID, bundleName)
	return true
}

func isDeviceConnected(deviceID string) bool {
	if deviceID == "" {
		return false
	}
	devices, err := listHdcDevicesFunc(false)
	if err != nil {
		// 无法确认设备列表时不误判为断开
		return true
	}
	for _, d := range devices {
		if d.ConnectKey == deviceID && d.Status == "Connected" {
			return true
		}
	}
	return false
}

// SyncConnectedDevices 根据当前已连接的鸿蒙设备列表同步 ArkHook 会话与启动等待标记：
// 1. 若某设备已断开，立即停止该设备的活跃会话与重启监听器（保留启动等待标记待重连后清理）；
// 2. 若某已连接设备存在遗留的启动等待标记且当前未运行 WaitForLaunch 抓包，自动执行 aa appdebug -c 清理。
func SyncConnectedDevices(connectedDeviceIDs []string) {
	connectedSet := make(map[string]struct{}, len(connectedDeviceIDs))
	for _, id := range connectedDeviceIDs {
		if id != "" {
			connectedSet[id] = struct{}{}
		}
	}

	var disconnectedSessions []*ArkHookCaptureSession
	var disconnectedWatchers []*ArkHookRestartWatcher
	var devicesToClear []string

	sessionsMutex.Lock()
	for _, s := range captureSessions {
		if _, ok := connectedSet[s.DeviceID]; !ok {
			disconnectedSessions = append(disconnectedSessions, s)
		}
	}
	for _, w := range restartWatchers {
		if _, ok := connectedSet[w.DeviceID]; !ok {
			disconnectedWatchers = append(disconnectedWatchers, w)
		}
	}
	for deviceID := range connectedSet {
		if _, tracked := appDebugWaitDevices[deviceID]; !tracked {
			continue
		}
		if hasActiveWaitForLaunchLocked(deviceID) {
			continue
		}
		if _, clearing := clearingAppDebugDevices[deviceID]; clearing {
			continue
		}
		clearingAppDebugDevices[deviceID] = struct{}{}
		devicesToClear = append(devicesToClear, deviceID)
	}
	sessionsMutex.Unlock()

	if len(disconnectedSessions) > 0 || len(disconnectedWatchers) > 0 {
		go func() {
			for _, w := range disconnectedWatchers {
				log.Printf("[ArkHook] 检测到设备已断开，停止重启监听: device=%s, process=%s", w.DeviceID, w.ProcessName)
				w.stopWithReason("deviceDisconnected")
			}
			for _, s := range disconnectedSessions {
				log.Printf("[ArkHook] 检测到设备已断开，停止抓包会话: device=%s, pid=%d", s.DeviceID, s.PID)
				s.stop("deviceDisconnected")
			}
		}()
	}

	for _, deviceID := range devicesToClear {
		go func(id string) {
			defer func() {
				sessionsMutex.Lock()
				delete(clearingAppDebugDevices, id)
				sessionsMutex.Unlock()
			}()
			// 再次确认没有刚启动的 WaitForLaunch 会话
			sessionsMutex.RLock()
			active := hasActiveWaitForLaunchLocked(id)
			sessionsMutex.RUnlock()
			if active {
				return
			}
			log.Printf("[ArkHook] 检测到设备 %s 处于非启动等待 Hook 状态但存在遗留 aa appdebug，自动清理", id)
			clearAppDebugWaitForDevice(id, false)
		}(deviceID)
	}
}
