package hypium

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"Hadice/backend/hdc"
)

func TestParseAgentVersionAndShouldUpdate(t *testing.T) {
	if got := parseAgentVersion("UITEST_AGENT_LIBRARY@v0.0.0#1.2.5"); got != "1.2.5" {
		t.Fatalf("expected 1.2.5, got %q", got)
	}
	if got := parseAgentVersion("UITEST_AGENT_LIBRARY@v1.1.10"); got != "1.1.10" {
		t.Fatalf("expected 1.1.10, got %q", got)
	}

	// Device already has newer 1.2.5 -> must NOT downgrade to local 1.2.2
	needUpdate, forceRestart := shouldUpdateAgent("/tmp/uitest_agent_v1.2.2.so", "UITEST_AGENT_LIBRARY@v0.0.0#1.2.5")
	if needUpdate || forceRestart {
		t.Fatalf("expected no update when remote 1.2.5 > local 1.2.2, got need=%v force=%v", needUpdate, forceRestart)
	}

	// Device has older 1.2.1 -> should update without forced kill if running
	needUpdate, forceRestart = shouldUpdateAgent("/tmp/uitest_agent_v1.2.2.so", "UITEST_AGENT_LIBRARY@v0.0.0#1.2.1")
	if !needUpdate || forceRestart {
		t.Fatalf("expected update=true force=false for 1.2.1 -> 1.2.2, got need=%v force=%v", needUpdate, forceRestart)
	}

	// Minor mismatch (1.1.10 vs 1.2.2) -> must force restart
	needUpdate, forceRestart = shouldUpdateAgent("/tmp/uitest_agent_v1.2.2.so", "UITEST_AGENT_LIBRARY@v0.0.0#1.1.10")
	if !needUpdate || !forceRestart {
		t.Fatalf("expected update=true force=true for minor mismatch, got need=%v force=%v", needUpdate, forceRestart)
	}

	// Missing remote agent -> must update
	needUpdate, forceRestart = shouldUpdateAgent("/tmp/uitest_agent_v1.2.2.so", "MISSING")
	if !needUpdate || !forceRestart {
		t.Fatalf("expected update=true force=true for missing agent, got need=%v force=%v", needUpdate, forceRestart)
	}
}

func TestParseHarmonyDeviceProbe(t *testing.T) {
	raw := `
VER:7.0.0.1
MD5:d20b1ff029e93a017f8bf7ffcfe478a9  /data/local/tmp/libscreen_casting.z.so
SIZE:806,0,1260,2720
CLOUD:0
PID:4953
PID:5012
`
	probe := parseHarmonyDeviceProbe(raw)
	if probe.UiTestVersion != "7.0.0.1" {
		t.Fatalf("unexpected version: %q", probe.UiTestVersion)
	}
	if !probe.UseUnixSocket {
		t.Fatalf("expected UseUnixSocket=true for uitest 7.0.0.1")
	}
	if probe.RemoteMD5 != "d20b1ff029e93a017f8bf7ffcfe478a9" {
		t.Fatalf("unexpected md5: %q", probe.RemoteMD5)
	}
	if probe.CoverWidth != 1260 || probe.CoverHeight != 2720 {
		t.Fatalf("unexpected size: %dx%d", probe.CoverWidth, probe.CoverHeight)
	}
	if probe.IsCloudDevice {
		t.Fatalf("expected IsCloudDevice=false")
	}
	if len(probe.RunningPIDs) != 2 || probe.RunningPIDs[0] != "4953" || probe.RunningPIDs[1] != "5012" {
		t.Fatalf("unexpected PIDs: %v", probe.RunningPIDs)
	}

	oldProbe := parseHarmonyDeviceProbe("VER:5.1.1.3\nCLOUD:1\n")
	if oldProbe.UseUnixSocket {
		t.Fatalf("expected UseUnixSocket=false for uitest 5.1.1.3")
	}
	if !oldProbe.IsCloudDevice {
		t.Fatalf("expected IsCloudDevice=true")
	}
}

func TestH264OptionsFromQuality(t *testing.T) {
	high := H264OptionsFromQuality(0.9)
	if high.Scale != 1 || high.BitRate != 30*1024*1024 || high.IFrameInterval != 2000 || high.RepeatInterval != 33 {
		t.Fatalf("unexpected high quality options: %+v", high)
	}
	mid := H264OptionsFromQuality(0.7)
	if mid.Scale != 1 || mid.BitRate != 18*1024*1024 {
		t.Fatalf("unexpected mid quality options: %+v", mid)
	}
	low := H264OptionsFromQuality(0.4)
	if low.Scale != 2 || low.BitRate != 10*1024*1024 {
		t.Fatalf("unexpected low quality options: %+v", low)
	}
}

func TestProcessAnnexBPacketSingleEmitAndSPSRotation(t *testing.T) {
	c := NewH264Capture(NewDevice("test-sn"))
	c.startedAt = time.Now()

	// Valid minimal SPS/PPS + IDR
	sps1 := []byte{0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28, 0xAC, 0xD9, 0x40}
	pps1 := []byte{0x00, 0x00, 0x00, 0x01, 0x68, 0xEB, 0xE3, 0xCB}
	idr := []byte{0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21, 0xA0}
	delta := []byte{0x00, 0x00, 0x00, 0x01, 0x41, 0x9A, 0x22, 0x33}

	// 1) Pure config packet (SPS+PPS only) -> must emit ONLY 1 config frame, NO bogus VCL frame
	configOnly := append(append([]byte(nil), sps1...), pps1...)
	c.processAnnexBPacket(configOnly)
	if got := len(c.queue); got != 1 {
		t.Fatalf("expected 1 frame for SPS+PPS only packet, got %d", got)
	}
	f1 := <-c.queue
	if !f1.IsConfig || f1.Data[0] != 1 {
		t.Fatalf("expected AVCDecoderConfigRecord, got isConfig=%v firstByte=%d", f1.IsConfig, f1.Data[0])
	}

	// 2) Same SPS+PPS + IDR -> must emit ONLY 1 IDR AVCC frame (no duplicate config, no double IDR!)
	idrWithConfig := append(append([]byte(nil), configOnly...), idr...)
	c.processAnnexBPacket(idrWithConfig)
	if got := len(c.queue); got != 1 {
		t.Fatalf("expected 1 frame for repeated SPS+PPS+IDR, got %d", got)
	}
	f2 := <-c.queue
	if f2.IsConfig || !f2.IsKeyframe {
		t.Fatalf("expected keyframe VCL, got isConfig=%v isKey=%v", f2.IsConfig, f2.IsKeyframe)
	}
	nalLen := binary.BigEndian.Uint32(f2.Data[:4])
	if int(nalLen) != len(idr)-4 || f2.Data[4]&0x1F != 5 {
		t.Fatalf("expected single AVCC IDR NAL, got len=%d nalType=%d", nalLen, f2.Data[4]&0x1F)
	}

	// 3) Delta P-frame
	c.processAnnexBPacket(delta)
	if got := len(c.queue); got != 1 {
		t.Fatalf("expected 1 delta frame, got %d", got)
	}
	f3 := <-c.queue
	if f3.IsConfig || f3.IsKeyframe {
		t.Fatalf("expected delta frame, got isConfig=%v isKey=%v", f3.IsConfig, f3.IsKeyframe)
	}

	// 4) Changed SPS (simulating orientation / foldable resize) + IDR -> must emit new config + IDR
	sps2 := []byte{0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x2A, 0xAC, 0xD9, 0x41}
	rotated := append(append(append([]byte(nil), sps2...), pps1...), idr...)
	c.processAnnexBPacket(rotated)
	if got := len(c.queue); got != 2 {
		t.Fatalf("expected 2 frames (new config + IDR) after SPS change, got %d", got)
	}
	cfg2 := <-c.queue
	idr2 := <-c.queue
	if !cfg2.IsConfig || cfg2.Data[3] != 0x2A {
		t.Fatalf("expected updated config record with level 0x2A, got %x", cfg2.Data)
	}
	if idr2.IsConfig || !idr2.IsKeyframe {
		t.Fatalf("expected IDR after updated config")
	}
}

func TestGOPAwareQueueDropAndIDRDrain(t *testing.T) {
	c := NewH264Capture(NewDevice("test-sn"))
	c.queue = make(chan H264Frame, 6)

	// Fill queue with 1 config + 5 deltas -> queue full
	c.enqueueFrame(H264Frame{Data: []byte{1, 2}, IsConfig: true, IsKeyframe: true, PTS: 1})
	for i := 0; i < 5; i++ {
		c.enqueueFrame(H264Frame{Data: []byte{byte(i)}, PTS: int64(i + 2)})
	}

	// Next delta overflows -> enters droppingUntilIDR=true
	c.enqueueFrame(H264Frame{Data: []byte{99}, PTS: 100})
	if !c.droppingUntilIDR {
		t.Fatalf("expected droppingUntilIDR=true after delta overflow")
	}

	// Consume 1 frame; subsequent delta MUST still be dropped until IDR arrives (prevents mosaic!)
	_ = <-c.queue // config
	_ = <-c.queue // delta 0
	c.enqueueFrame(H264Frame{Data: []byte{100}, PTS: 101})
	if len(c.queue) != 4 {
		t.Fatalf("expected delta to be skipped while droppingUntilIDR=true, queue len=%d", len(c.queue))
	}

	// Now push a fresh config + IDR: IDR must clear stale deltas while preserving config!
	cfg := H264Frame{Data: []byte{0xAA}, IsConfig: true, IsKeyframe: true, PTS: 200}
	idr := H264Frame{Data: []byte{0xBB}, IsKeyframe: true, PTS: 201}
	c.enqueueFrame(cfg)
	c.enqueueFrame(idr)

	if c.droppingUntilIDR {
		t.Fatalf("expected droppingUntilIDR=false after IDR")
	}
	if len(c.queue) != 2 {
		t.Fatalf("expected stale deltas drained leaving [config, idr], got len=%d", len(c.queue))
	}
	gotCfg := <-c.queue
	gotIDR := <-c.queue
	if !gotCfg.IsConfig || !bytes.Equal(gotCfg.Data, cfg.Data) {
		t.Fatalf("expected preserved config first, got %+v", gotCfg)
	}
	if !gotIDR.IsKeyframe || !bytes.Equal(gotIDR.Data, idr.Data) {
		t.Fatalf("expected fresh IDR second, got %+v", gotIDR)
	}
}

func TestLiveHarmonyH264Mirror(t *testing.T) {
	sn := os.Getenv("HADICE_LIVE_HARMONY_SN")
	if sn == "" {
		t.Skip("set HADICE_LIVE_HARMONY_SN=<deviceSn> to run live HarmonyOS H.264 benchmark")
	}

	// Point hdc.SetBinDir to repo assets directory (go test runs with cwd=backend/hypium)
	repoRoot, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	hdc.SetBinDir(filepath.Join(repoRoot, "assets", runtime.GOOS, runtime.GOARCH, "bin"))

	// Clear cached remote .so to measure genuine cold start first
	_, _ = hdc.ExecuteHdcWithTimeout([]string{"-t", sn, "shell", "rm -f /data/local/tmp/libscreen_casting.z.so"}, 5*time.Second)

	runPass := func(label string, quality float64) {
		dev := NewDevice(sn)
		defer dev.Close()

		opts := H264OptionsFromQuality(quality)
		cap := NewH264CaptureWithOptions(dev, opts)

		var configCount, keyCount, deltaCount, totalBytes atomic.Int64
		var spsW, spsH atomic.Int32
		firstCfgCh := make(chan time.Duration, 1)
		firstKeyCh := make(chan time.Duration, 1)

		t0 := time.Now()
		err := cap.Start(func(frame H264Frame) {
			totalBytes.Add(int64(len(frame.Data)))
			if frame.IsConfig {
				if configCount.Add(1) == 1 {
					spsW.Store(int32(frame.Width))
					spsH.Store(int32(frame.Height))
					select {
					case firstCfgCh <- time.Since(t0):
					default:
					}
				}
				return
			}
			if frame.IsKeyframe {
				if keyCount.Add(1) == 1 {
					select {
					case firstKeyCh <- time.Since(t0):
					default:
					}
				}
			} else {
				deltaCount.Add(1)
			}
		})
		startDur := time.Since(t0)
		if err != nil {
			t.Fatalf("[%s] Start failed after %v: %v", label, startDur, err)
		}

		// Also verify async GestureChannel startup on shared rpcPort
		type gestureRes struct {
			dur time.Duration
			err error
		}
		gestureDone := make(chan gestureRes, 1)
		tGesture := time.Now()
		go func() {
			ch, gErr := NewGestureChannel(dev)
			dur := time.Since(tGesture)
			if ch != nil {
				_ = ch.Close()
			}
			gestureDone <- gestureRes{dur: dur, err: gErr}
		}()

		var cfgDur, keyDur time.Duration
		select {
		case cfgDur = <-firstCfgCh:
		case <-time.After(4 * time.Second):
			_ = cap.Stop()
			t.Fatalf("[%s] timeout waiting for first H.264 config frame", label)
		}
		select {
		case keyDur = <-firstKeyCh:
		case <-time.After(4 * time.Second):
			_ = cap.Stop()
			t.Fatalf("[%s] timeout waiting for first H.264 keyframe", label)
		}

		// Collect frames for 2s to measure throughput and stability
		time.Sleep(2 * time.Second)
		cap.RequestIDRFrame()
		time.Sleep(300 * time.Millisecond)

		if gRes := <-gestureDone; gRes.err != nil {
			t.Logf("[%s] GestureChannel warning: %v", label, gRes.err)
		} else {
			t.Logf("[%s] GestureChannel ready in %v", label, gRes.dur)
		}

		if err := cap.Stop(); err != nil {
			t.Fatalf("[%s] Stop failed: %v", label, err)
		}

		frames := keyCount.Load() + deltaCount.Load()
		t.Logf("[%s] PASS: start=%v firstConfig=%v firstKey=%v sps=%dx%d configs=%d keys=%d deltas=%d totalFrames=%d bytes=%.1fKB",
			label, startDur, cfgDur, keyDur, spsW.Load(), spsH.Load(),
			configCount.Load(), keyCount.Load(), deltaCount.Load(), frames, float64(totalBytes.Load())/1024.0)
	}

	runPass("COLD-scale1-0.9", 0.9)
	runPass("WARM-scale1-0.9", 0.9)
	runPass("WARM-scale2-0.5", 0.5)
}
