package arkhook

import (
	"bytes"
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
		t.Logf("  [%d] %v %v status=%v reqBodyLen=%d respBodyLen=%d",
			i, req["method"], req["url"], req["statusCode"],
			len(req["requestBody"].(string)), len(req["responseBody"].(string)))
	}
	if len(received) == 0 {
		t.Fatalf("expected at least 1 live HTTP request during 6s capture")
	}
}
