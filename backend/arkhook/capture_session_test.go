package arkhook

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"Hadice/backend/hdc"
	"Hadice/backend/hiprofiler"
)

func TestEmbeddedABCBytecode(t *testing.T) {
	if len(installABC) < 16 {
		t.Fatalf("installABC too small: %d", len(installABC))
	}
	if !bytes.HasPrefix(installABC, []byte("PANDA")) {
		t.Fatalf("installABC missing PANDA header: %x", installABC[:8])
	}
	if len(uninstallABC) < 16 {
		t.Fatalf("uninstallABC too small: %d", len(uninstallABC))
	}
	if !bytes.HasPrefix(uninstallABC, []byte("PANDA")) {
		t.Fatalf("uninstallABC missing PANDA header: %x", uninstallABC[:8])
	}
}

func TestWebSocketFrameRoundTrip(t *testing.T) {
	cases := []struct {
		name    string
		payload []byte
		masked  bool
	}{
		{name: "small-masked", payload: []byte(`{"id":1,"method":"Runtime.enable"}`), masked: true},
		{name: "medium-masked", payload: []byte(strings.Repeat("a", 500)), masked: true},
		{name: "large-unmasked", payload: []byte(strings.Repeat("b", 70000)), masked: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			if err := writeWSFrame(&buf, 0x1, tc.payload, tc.masked); err != nil {
				t.Fatalf("writeWSFrame failed: %v", err)
			}
			opcode, got, err := readWSFrame(&buf)
			if err != nil {
				t.Fatalf("readWSFrame failed: %v", err)
			}
			if opcode != 0x1 {
				t.Fatalf("unexpected opcode: got %d want 1", opcode)
			}
			if !bytes.Equal(got, tc.payload) {
				t.Fatalf("payload mismatch: got %d bytes want %d bytes", len(got), len(tc.payload))
			}
		})
	}
}

func TestConvertHookEventToNetworkRequest(t *testing.T) {
	ev := &hookEventPayload{
		Type:            "http_event",
		Source:          "net.http",
		ID:              "arkhook-1-1",
		Timestamp:       1700000000000,
		Duration:        128,
		Method:          "post",
		URL:             "https://api.example.com/v1/order",
		StatusCode:      200,
		RequestHeaders:  map[string]string{"Content-Type": "application/json"},
		ResponseHeaders: map[string]string{"Content-Type": "application/json"},
		RequestBody:     `{"city_id":1002}`,
		ResponseBody:    `{"ret":0}`,
		Mocked:          true,
		MockRuleID:      "rule-1",
		MockRuleName:    "规则1",
	}

	req := convertHookEventToNetworkRequest(ev)
	if req["method"] != "POST" {
		t.Fatalf("method got %v want POST", req["method"])
	}
	if req["requestBody"] != `{"city_id":1002}` {
		t.Fatalf("requestBody mismatch: %v", req["requestBody"])
	}
	if req["responseBody"] != `{"ret":0}` {
		t.Fatalf("responseBody mismatch: %v", req["responseBody"])
	}
	if req["statusCode"] != 200 {
		t.Fatalf("statusCode mismatch: %v", req["statusCode"])
	}
	if req["duration"] != int64(128) {
		t.Fatalf("duration mismatch: %v", req["duration"])
	}
	extra, ok := req["extra"].(map[string]interface{})
	if !ok || extra["mocked"] != true || extra["mockRuleName"] != "规则1" {
		t.Fatalf("expected extra.mocked=true, got %#v", req["extra"])
	}
}

func TestPushMockConfigBroadcastAndHookReadyAutoPush(t *testing.T) {
	deviceID := "test-mock-device"
	cfg := `{"enabled":true,"rules":[{"id":"r1","name":"规则1","enabled":true,"matchCondition":{"urlPattern":"example"},"responseMode":"replace","responseConfig":{"statusCode":200,"body":"{\"mock\":true}"}}]}`

	// 1. 无会话时调用 PushMockConfig 应成功并缓存
	if err := PushMockConfig(deviceID, cfg); err != nil {
		t.Fatalf("PushMockConfig without active session failed: %v", err)
	}
	defer func() {
		sessionsMutex.Lock()
		delete(mockConfigs, deviceID)
		sessionsMutex.Unlock()
	}()

	// 2. 模拟新连接发送 hook_ready，后端应自动下发缓存的 mock_config_update
	serverConn, clientConn := net.Pipe()
	defer serverConn.Close()
	defer clientConn.Close()

	session := &ArkHookCaptureSession{
		DeviceID:  deviceID,
		PID:       1234,
		isRunning: true,
		conns:     map[net.Conn]struct{}{serverConn: {}},
	}
	go session.handleConn(serverConn)

	if _, err := clientConn.Write([]byte(`{"type":"hook_ready","hooks":3}` + "\n")); err != nil {
		t.Fatalf("write hook_ready failed: %v", err)
	}

	_ = clientConn.SetReadDeadline(time.Now().Add(2 * time.Second))
	line, err := bufio.NewReader(clientConn).ReadString('\n')
	if err != nil {
		t.Fatalf("read mock_config_update failed: %v", err)
	}
	var pkt map[string]interface{}
	if err := json.Unmarshal([]byte(line), &pkt); err != nil {
		t.Fatalf("unmarshal packet failed: %v", err)
	}
	if pkt["type"] != "mock_config_update" {
		t.Fatalf("unexpected packet type: %v", pkt["type"])
	}
	data, ok := pkt["data"].(map[string]interface{})
	if !ok || data["enabled"] != true {
		t.Fatalf("unexpected mock data: %v", pkt["data"])
	}
}

func TestLiveDeviceCapture(t *testing.T) {
	deviceID := os.Getenv("ARKHOOK_LIVE_DEVICE")
	bundle := os.Getenv("ARKHOOK_LIVE_BUNDLE")
	if deviceID == "" || bundle == "" {
		t.Skip("set ARKHOOK_LIVE_DEVICE and ARKHOOK_LIVE_BUNDLE to run live device test")
	}

	pid, found, err := hiprofiler.QueryPidByProcessName(deviceID, bundle)
	if err != nil || !found || pid <= 0 {
		t.Fatalf("target process not running: found=%v pid=%d err=%v", found, pid, err)
	}

	var mu sync.Mutex
	var received []map[string]interface{}
	emit := func(eventName string, data interface{}) {
		if eventName != "networkCapture:requestReceived" {
			return
		}
		if m, ok := data.(map[string]interface{}); ok {
			if req, ok := m["request"].(map[string]interface{}); ok {
				mu.Lock()
				received = append(received, req)
				mu.Unlock()
			}
		}
	}

	if mockJSON := os.Getenv("ARKHOOK_LIVE_MOCK_JSON"); mockJSON != "" {
		if err := PushMockConfig(deviceID, mockJSON); err != nil {
			t.Fatalf("PushMockConfig failed: %v", err)
		}
		defer func() { _ = PushMockConfig(deviceID, `{"enabled":false,"rules":[]}`) }()
	}

	if err := StartCapture(CaptureConfig{
		DeviceID:    deviceID,
		PID:         pid,
		BundleName:  bundle,
		ProcessName: bundle,
		EmitEvent:   emit,
	}); err != nil {
		t.Fatalf("StartCapture failed: %v", err)
	}
	defer StopAllCaptures(deviceID)

	time.Sleep(6 * time.Second)

	if err := StopCapture(deviceID, pid); err != nil {
		t.Fatalf("StopCapture failed: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	t.Logf("captured %d live requests from %s (pid=%d)", len(received), bundle, pid)
	for i, req := range received {
		if i >= 5 {
			break
		}
		respBody := req["responseBody"].(string)
		preview := respBody
		if len(preview) > 120 {
			preview = preview[:120] + "..."
		}
		t.Logf("  [%d] %v %v status=%v reqBodyLen=%d respBodyLen=%d preview=%q",
			i, req["method"], req["url"], req["statusCode"],
			len(req["requestBody"].(string)), len(respBody), preview)
	}
	if len(received) == 0 {
		t.Fatalf("expected at least 1 live HTTP request during 6s capture")
	}
}

func resetArkHookTestState(t *testing.T) {
	t.Helper()
	origExec := hdcExecFunc
	origQueryPid := queryPidFunc
	origListDevices := listHdcDevicesFunc

	sessionsMutex.Lock()
	captureSessions = make(map[string]*ArkHookCaptureSession)
	restartWatchers = make(map[string]*ArkHookRestartWatcher)
	appDebugWaitDevices = make(map[string]string)
	clearingAppDebugDevices = make(map[string]struct{})
	appDebugWaitStatePath = ""
	sessionsMutex.Unlock()

	t.Cleanup(func() {
		hdcExecFunc = origExec
		queryPidFunc = origQueryPid
		listHdcDevicesFunc = origListDevices

		sessionsMutex.Lock()
		captureSessions = make(map[string]*ArkHookCaptureSession)
		restartWatchers = make(map[string]*ArkHookRestartWatcher)
		appDebugWaitDevices = make(map[string]string)
		clearingAppDebugDevices = make(map[string]struct{})
		appDebugWaitStatePath = ""
		sessionsMutex.Unlock()
	})
}

func TestAppDebugWaitPersistAndClearOnReconnect(t *testing.T) {
	resetArkHookTestState(t)
	tmpDir := t.TempDir()
	InitStateDir(tmpDir)

	deviceID := "harmony-dev-1"
	bundle := "com.example.demo"

	var mu sync.Mutex
	var cmds []string
	deviceOnline := true

	hdcExecFunc = func(args []string, timeout time.Duration) (*hdc.HdcResult, error) {
		cmd := strings.Join(args, " ")
		mu.Lock()
		cmds = append(cmds, cmd)
		online := deviceOnline
		mu.Unlock()

		if !online {
			return &hdc.HdcResult{
				Success: true,
				Output:  "[Fail]ExecuteCommand need connect-key? Please confirm a device by help info",
			}, nil
		}
		return &hdc.HdcResult{Success: true, Output: "successfully"}, nil
	}

	// 1. 开启启动等待后应写入持久化文件
	if err := enableAppDebugWait(deviceID, bundle); err != nil {
		t.Fatalf("enableAppDebugWait failed: %v", err)
	}
	stateFile := filepath.Join(tmpDir, appDebugWaitStateFileName)
	if _, err := os.Stat(stateFile); err != nil {
		t.Fatalf("expected state file to exist: %v", err)
	}

	// 2. 手机断开时清理失败，记录必须保留（不能提前删掉）
	mu.Lock()
	deviceOnline = false
	mu.Unlock()
	if cleared := clearAppDebugWaitForDevice(deviceID, false); cleared {
		t.Fatalf("expected clearAppDebugWaitForDevice to fail while device offline")
	}
	if !isAppDebugWaitTracked(deviceID) {
		t.Fatalf("expected device to stay tracked after offline clear failure")
	}

	// 3. 模拟 Hadice 异常重启：清空内存后重新 InitStateDir，再重连设备
	sessionsMutex.Lock()
	appDebugWaitDevices = make(map[string]string)
	sessionsMutex.Unlock()

	InitStateDir(tmpDir)
	if !isAppDebugWaitTracked(deviceID) {
		t.Fatalf("expected InitStateDir to reload persisted device")
	}

	mu.Lock()
	deviceOnline = true
	mu.Unlock()
	SyncConnectedDevices([]string{deviceID})

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if !isAppDebugWaitTracked(deviceID) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if isAppDebugWaitTracked(deviceID) {
		t.Fatalf("expected SyncConnectedDevices to clear stale appdebug on reconnect")
	}
	if _, err := os.Stat(stateFile); !os.IsNotExist(err) {
		t.Fatalf("expected state file to be removed after clear, err=%v", err)
	}
}

func TestSyncConnectedDevicesKeepsWaitWhileActiveAndStopsOnDisconnect(t *testing.T) {
	resetArkHookTestState(t)
	InitStateDir(t.TempDir())

	deviceID := "harmony-dev-2"
	bundle := "com.example.active"

	var mu sync.Mutex
	clearCalls := 0
	deviceOnline := true
	hdcExecFunc = func(args []string, timeout time.Duration) (*hdc.HdcResult, error) {
		cmd := strings.Join(args, " ")
		mu.Lock()
		online := deviceOnline
		if strings.Contains(cmd, "aa appdebug -c") {
			clearCalls++
		}
		mu.Unlock()
		if !online {
			return &hdc.HdcResult{Success: false, Output: "[Fail]Target not found"}, fmt.Errorf("offline")
		}
		return &hdc.HdcResult{Success: true, Output: "successfully"}, nil
	}

	if err := enableAppDebugWait(deviceID, bundle); err != nil {
		t.Fatalf("enableAppDebugWait failed: %v", err)
	}

	// 注册一个运行中的 WaitForLaunch 会话
	var eventMu sync.Mutex
	var lastState, lastReason string
	session := &ArkHookCaptureSession{
		DeviceID:      deviceID,
		PID:           4321,
		BundleName:    bundle,
		ProcessName:   bundle,
		WaitForLaunch: true,
		stopCh:        make(chan struct{}),
		isRunning:     true,
		conns:         make(map[net.Conn]struct{}),
		emitEvent: func(eventName string, data interface{}) {
			if m, ok := data.(map[string]interface{}); ok {
				eventMu.Lock()
				lastState, _ = m["state"].(string)
				lastReason, _ = m["reason"].(string)
				eventMu.Unlock()
			}
		},
	}
	sessionsMutex.Lock()
	captureSessions[sessionKey(deviceID, 4321)] = session
	sessionsMutex.Unlock()

	// 设备在线且处于 WaitForLaunch 抓包中时，SyncConnectedDevices 不应清理 aa appdebug
	SyncConnectedDevices([]string{deviceID})
	time.Sleep(100 * time.Millisecond)
	mu.Lock()
	gotCalls := clearCalls
	mu.Unlock()
	if gotCalls != 0 {
		t.Fatalf("expected 0 clear calls while WaitForLaunch session is active, got %d", gotCalls)
	}

	// 设备断开后，SyncConnectedDevices 应停止会话并保留待清理标记
	mu.Lock()
	deviceOnline = false
	mu.Unlock()
	SyncConnectedDevices([]string{})

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if !session.running() {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if session.running() {
		t.Fatalf("expected session to stop when device disconnected")
	}
	eventMu.Lock()
	gotState, gotReason := lastState, lastReason
	eventMu.Unlock()
	if gotState != "idle" || gotReason != "deviceDisconnected" {
		t.Fatalf("expected idle/deviceDisconnected, got %s/%s", gotState, gotReason)
	}
	if !isAppDebugWaitTracked(deviceID) {
		t.Fatalf("expected appDebugWait tracking to remain persisted while device is offline")
	}

	// 设备重新连接后（此时已无活跃会话），应自动清理 aa appdebug
	mu.Lock()
	deviceOnline = true
	mu.Unlock()
	SyncConnectedDevices([]string{deviceID})

	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if !isAppDebugWaitTracked(deviceID) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if isAppDebugWaitTracked(deviceID) {
		t.Fatalf("expected appDebugWait to be cleared after device reconnected")
	}
}

func TestStopCaptureAndNonWaitStartForceClearAppDebug(t *testing.T) {
	resetArkHookTestState(t)

	deviceID := "harmony-dev-3"
	var mu sync.Mutex
	clearCalls := 0
	hdcExecFunc = func(args []string, timeout time.Duration) (*hdc.HdcResult, error) {
		if strings.Contains(strings.Join(args, " "), "aa appdebug -c") {
			mu.Lock()
			clearCalls++
			mu.Unlock()
		}
		return &hdc.HdcResult{Success: true, Output: "cancel app debug successfully."}, nil
	}

	// 即使内存中没有活跃会话和记录，手动 StopCapture 也应清理残留 aa appdebug
	if err := StopCapture(deviceID, 9999); err != nil {
		t.Fatalf("StopCapture failed: %v", err)
	}
	// StopAllCaptures 指定设备时也应清理
	StopAllCaptures(deviceID)

	mu.Lock()
	got := clearCalls
	mu.Unlock()
	if got != 2 {
		t.Fatalf("expected 2 forced aa appdebug -c calls, got %d", got)
	}
}

func TestStopAllCapturesEmptyDeviceIncludesTrackedAppDebugDevices(t *testing.T) {
	resetArkHookTestState(t)
	InitStateDir(t.TempDir())

	deviceID := "harmony-dev-4"
	var mu sync.Mutex
	clearedDevices := make([]string, 0)
	hdcExecFunc = func(args []string, timeout time.Duration) (*hdc.HdcResult, error) {
		cmd := strings.Join(args, " ")
		if strings.Contains(cmd, "aa appdebug -c") && len(args) >= 2 {
			mu.Lock()
			clearedDevices = append(clearedDevices, args[1])
			mu.Unlock()
		}
		return &hdc.HdcResult{Success: true, Output: "successfully"}, nil
	}

	if err := enableAppDebugWait(deviceID, "com.example.shutdown"); err != nil {
		t.Fatalf("enableAppDebugWait failed: %v", err)
	}

	// 应用退出调用 StopAllCaptures("") 时，即使没有活跃会话也应清理已记录的设备
	StopAllCaptures("")

	mu.Lock()
	got := append([]string(nil), clearedDevices...)
	mu.Unlock()
	if len(got) != 1 || got[0] != deviceID {
		t.Fatalf("expected StopAllCaptures(\"\") to clear %s, got %v", deviceID, got)
	}
	if isAppDebugWaitTracked(deviceID) {
		t.Fatalf("expected %s to be removed after StopAllCaptures", deviceID)
	}
}
