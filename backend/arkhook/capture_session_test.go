package arkhook

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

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
