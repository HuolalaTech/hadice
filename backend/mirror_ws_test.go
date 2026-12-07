package backend

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestMirrorWSHubBinaryStreamingAndIDR(t *testing.T) {
	hub := getMirrorWSHub()
	var idrRequests atomic.Int32

	wsURL, err := hub.RegisterSession("harmony-test-1", func() {
		idrRequests.Add(1)
	})
	if err != nil {
		t.Fatalf("RegisterSession failed: %v", err)
	}
	defer hub.UnregisterSession("harmony-test-1")

	// Publish codec & config BEFORE client connects to verify zero-race replay
	hub.PublishCodec("harmony-test-1", "h264", 0, 1260, 2720, 1)
	cfgBytes := []byte{0x01, 0x64, 0x00, 0x28, 0xFF, 0xE1}
	hub.PublishH264Frame("harmony-test-1", cfgBytes, true, true, 1260, 2720, 12345)

	// Invalid token must be rejected
	badURL := strings.Replace(wsURL, "token=", "token=invalid", 1)
	if _, resp, err := websocket.DefaultDialer.Dial(badURL, nil); err == nil {
		t.Fatalf("expected unauthorized error for invalid token")
	} else if resp != nil && resp.StatusCode != 401 {
		t.Fatalf("expected 401, got %d", resp.StatusCode)
	}

	// Connect with valid token
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial failed: %v", err)
	}
	defer conn.Close()

	// 1. Expect replayed codec JSON
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	mt, msg, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("read codec failed: %v", err)
	}
	if mt != websocket.TextMessage {
		t.Fatalf("expected text codec message, got type %d", mt)
	}
	var codec mirrorCodecPayload
	if err := json.Unmarshal(msg, &codec); err != nil {
		t.Fatalf("unmarshal codec failed: %v", err)
	}
	if codec.Width != 1260 || codec.Height != 2720 || codec.VideoScale != 1 {
		t.Fatalf("unexpected codec payload: %+v", codec)
	}

	// 2. Expect replayed config binary frame
	mt, binMsg, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("read config failed: %v", err)
	}
	if mt != websocket.BinaryMessage || len(binMsg) != mirrorBinaryHeader+len(cfgBytes) {
		t.Fatalf("unexpected config message: type=%d len=%d", mt, len(binMsg))
	}
	if binMsg[0] != mirrorFrameConfig {
		t.Fatalf("expected frameType=%d, got %d", mirrorFrameConfig, binMsg[0])
	}
	if gotPTS := binary.BigEndian.Uint64(binMsg[1:9]); gotPTS != 12345 {
		t.Fatalf("expected pts 12345, got %d", gotPTS)
	}
	if gotW := binary.BigEndian.Uint16(binMsg[9:11]); gotW != 1260 {
		t.Fatalf("expected width 1260, got %d", gotW)
	}
	if gotH := binary.BigEndian.Uint16(binMsg[11:13]); gotH != 2720 {
		t.Fatalf("expected height 2720, got %d", gotH)
	}
	if !bytes.Equal(binMsg[mirrorBinaryHeader:], cfgBytes) {
		t.Fatalf("config payload mismatch")
	}

	// 3. Live keyframe arrives cleanly over binary WS
	keyBytes := []byte{0x00, 0x00, 0x00, 0x02, 0x65, 0x88}
	if !hub.PublishH264Frame("harmony-test-1", keyBytes, false, true, 0, 0, 55555) {
		t.Fatalf("expected PublishH264Frame to report delivery to connected client")
	}
	mt, keyMsg, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("read keyframe failed: %v", err)
	}
	if mt != websocket.BinaryMessage || keyMsg[0] != mirrorFrameKeyframe || !bytes.Equal(keyMsg[mirrorBinaryHeader:], keyBytes) {
		t.Fatalf("unexpected keyframe message")
	}

	// 4. Client requestIDR message triggers backend callback
	beforeIDR := idrRequests.Load()
	if err := conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"requestIDR"}`)); err != nil {
		t.Fatalf("write requestIDR failed: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if idrRequests.Load() > beforeIDR {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if idrRequests.Load() <= beforeIDR {
		t.Fatalf("expected requestIDR callback to fire")
	}
}
