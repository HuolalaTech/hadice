package backend

import (
	"context"
	"encoding/base64"
	"fmt"
	"log"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"Hadice/backend/adb"
	"Hadice/backend/device"
	"Hadice/backend/hdc"
	"Hadice/backend/hypium"
	"Hadice/backend/scrcpy"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// DisplaySize 屏幕尺寸
type DisplaySize struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

// ScreenMirrorSession 屏幕投屏会话
type ScreenMirrorSession struct {
	DeviceID    string
	IsStreaming bool
	Transport   string
	WSURL       string
	VideoScale  int
	DisplaySize DisplaySize
	mu          sync.Mutex
	stopChan    chan struct{}
	ticker      *time.Ticker
	tempDir     string
	// hypium-driver 相关
	device        *hypium.Device
	rpcClient     *hypium.RpcClient
	screenCapture *hypium.ScreenCapture
	h264Capture   *hypium.H264Capture
	gesture       *hypium.GestureChannel
	powerAwake    bool
}

var (
	// screenMirrorSessions 存储所有投屏会话
	screenMirrorSessions = make(map[string]*ScreenMirrorSession)
	screenMirrorMutex    sync.RWMutex
)

// StartScreenMirror 开始投屏
//
// HarmonyOS 实现方式：使用 hypium-driver + agent.so + RPC 模式
// Android 实现方式：使用 scrcpy + FFmpeg 管道模式
// scale: 缩放比例（0.0-1.0），默认 0.6
func (a *App) StartScreenMirror(deviceSn string, scale float64) (map[string]interface{}, error) {
	log.Printf("[ScreenMirror] StartScreenMirror called for device: %s, scale: %.1f", deviceSn, scale)

	platform := deviceManager.GetDevicePlatform(deviceSn)
	log.Printf("[ScreenMirror] Device platform: %s", platform)

	if platform == device.PlatformAndroid {
		return a.startAndroidScreenMirror(deviceSn, scale)
	}

	return a.startHarmonyOSScreenMirror(deviceSn, scale)
}

// startAndroidScreenMirror 启动 Android 设备投屏（使用 scrcpy）
func (a *App) startAndroidScreenMirror(deviceSn string, scale float64) (map[string]interface{}, error) {
	log.Printf("[ScreenMirror] Starting Android screen mirror with scrcpy: %s", deviceSn)

	manager := scrcpy.GetManager()

	pauseClipDrain()
	if isAndroidStreaming(deviceSn) && manager.IsRunning(deviceSn) {
		log.Printf("[ScreenMirror] Android mirror already running for device: %s", deviceSn)
		return map[string]interface{}{"success": true}, nil
	}
	markAndroidStreaming(deviceSn, true)

	// 剪贴板会话只丢帧、不解码；投屏必须重新拉起，否则静止画面没有关键帧
	if manager.IsRunning(deviceSn) {
		_ = manager.StopMirror(deviceSn)
	}

	maxSize := int(1920 * scale)
	if maxSize <= 0 || maxSize > 1920 {
		maxSize = 1920
	}

	opts := scrcpy.DefaultOptions()
	opts.MaxSize = maxSize

	onError := func(err error) {
		log.Printf("[ScreenMirror] scrcpy error for device %s: %v", deviceSn, err)
		scrcpy.EmitError(deviceSn, err.Error())
	}

	// Retry up to 3 times: device-side app_process may linger after local adb shell is killed,
	// holding encoder resources. Each retry kills stale processes first.
	var lastErr error
	for attempt := 1; attempt <= 3; attempt++ {
		codec, err := manager.StartMirror(context.Background(), deviceSn, opts, onError)
		if err == nil {
			if codec != nil {
				scrcpy.EmitCodecMeta(deviceSn, codec)
			}
			go a.readAndroidFrames(deviceSn)
			log.Printf("[ScreenMirror] Android screen mirror started successfully: %s (attempt %d)", deviceSn, attempt)
			return map[string]interface{}{"success": true}, nil
		}
		lastErr = err
		log.Printf("[ScreenMirror] Attempt %d failed for %s: %v", attempt, deviceSn, err)
		if attempt < 3 {
			time.Sleep(time.Duration(attempt) * time.Second)
		}
	}

	log.Printf("[ScreenMirror] All attempts failed for %s", deviceSn)
	markAndroidStreaming(deviceSn, false)
	resumeClipDrainIfKept(deviceSn)
	return map[string]interface{}{
		"success": false,
		"error":   fmt.Sprintf("启动 scrcpy 失败: %v", lastErr),
	}, lastErr
}

func (a *App) readAndroidFrames(deviceSn string) {
	manager := scrcpy.GetManager()

	for manager.IsRunning(deviceSn) {
		frame, err := manager.ReadFrame(deviceSn)
		if err != nil {
			log.Printf("[ScreenMirror] Error reading frame for device %s: %v", deviceSn, err)
			break
		}
		if frame != nil {
			scrcpy.EmitFrame(deviceSn, frame)
		}
	}

	log.Printf("[ScreenMirror] Frame reading stopped for device: %s", deviceSn)
}

// startHarmonyOSScreenMirror 启动 HarmonyOS 设备投屏（优先 H.264 gRPC + 本地二进制 WebSocket，失败自动回退 JPEG）
func (a *App) startHarmonyOSScreenMirror(deviceSn string, scale float64) (map[string]interface{}, error) {
	tStart := time.Now()
	log.Printf("[ScreenMirror] Starting HarmonyOS screen mirror: %s (quality=%.2f)", deviceSn, scale)

	screenMirrorMutex.Lock()
	defer screenMirrorMutex.Unlock()

	// 检查是否已有会话
	if session, ok := screenMirrorSessions[deviceSn]; ok {
		session.mu.Lock()
		isStreaming := session.IsStreaming
		transport := session.Transport
		wsURL := session.WSURL
		videoScale := session.VideoScale
		displaySize := session.DisplaySize
		session.mu.Unlock()
		log.Printf("[ScreenMirror] Found existing session for device: %s, IsStreaming: %v", deviceSn, isStreaming)
		if isStreaming {
			return map[string]interface{}{
				"success":     true,
				"transport":   transport,
				"wsUrl":       wsURL,
				"videoScale":  videoScale,
				"displaySize": displaySize,
			}, nil
		}
		// 清理非活跃的残留会话
		log.Printf("[ScreenMirror] Cleaning up stale session for device: %s", deviceSn)
		cleanupHarmonySessionLocked(session)
		delete(screenMirrorSessions, deviceSn)
	}

	// 创建新会话
	session := &ScreenMirrorSession{
		DeviceID:    deviceSn,
		IsStreaming: false,
		VideoScale:  1,
		DisplaySize: DisplaySize{Width: 0, Height: 0},
		stopChan:    make(chan struct{}),
	}
	screenMirrorSessions[deviceSn] = session

	hypiumDev := hypium.NewDevice(deviceSn)
	session.device = hypiumDev

	h264Opts := hypium.H264OptionsFromQuality(scale)
	h264Capture := hypium.NewH264CaptureWithOptions(hypiumDev, h264Opts)

	hub := getMirrorWSHub()
	wsURL, wsErr := hub.RegisterSession(deviceSn, h264Capture.RequestIDRFrame)
	if wsErr != nil {
		log.Printf("[ScreenMirror] Binary WebSocket unavailable, will use Wails events: %v", wsErr)
		wsURL = ""
	}
	session.WSURL = wsURL

	h264Capture.SetErrorCallback(func(err error) {
		errMsg := err.Error()
		hub.PublishError(deviceSn, errMsg)
		emitError(context.Background(), deviceSn, errMsg)
	})

	// H.264 帧优先走零 Base64 的本地二进制 WebSocket；无 WS 连接时降级走 Wails 事件，保证兼容性。
	emitH264Frame := func(frame hypium.H264Frame) {
		if frame.IsConfig && frame.Width > 0 && frame.Height > 0 {
			session.mu.Lock()
			if session.DisplaySize.Width == 0 || session.DisplaySize.Height == 0 {
				session.DisplaySize = DisplaySize{
					Width:  frame.Width * h264Opts.Scale,
					Height: frame.Height * h264Opts.Scale,
				}
			}
			session.mu.Unlock()
		}

		if hub.PublishH264Frame(deviceSn, frame.Data, frame.IsConfig, frame.IsKeyframe, frame.Width, frame.Height, frame.PTS) {
			return
		}
		app := application.Get()
		if app == nil {
			return
		}
		app.Event.Emit("screenMirror:frame", map[string]interface{}{
			"deviceSn":   deviceSn,
			"transport":  "h264",
			"data":       base64.StdEncoding.EncodeToString(frame.Data),
			"isKeyframe": frame.IsKeyframe,
			"isConfig":   frame.IsConfig,
			"pts":        frame.PTS,
		})
	}

	// 关键路径：直接启动 HarmonyOS H.264 gRPC 录屏流（不阻塞在 uitest/GestureChannel/power-shell 上）
	if err := h264Capture.Start(emitH264Frame); err == nil {
		probe := h264Capture.ProbeResult()
		if probe.CoverWidth > 0 && probe.CoverHeight > 0 {
			session.DisplaySize = DisplaySize{
				Width:  probe.CoverWidth,
				Height: probe.CoverHeight,
			}
		}

		session.mu.Lock()
		session.h264Capture = h264Capture
		session.Transport = "h264"
		session.VideoScale = h264Opts.Scale
		session.IsStreaming = true
		displaySize := session.DisplaySize
		session.mu.Unlock()

		if displaySize.Width > 0 && displaySize.Height > 0 {
			hub.PublishCodec(deviceSn, "h264", 0, displaySize.Width, displaySize.Height, h264Opts.Scale)
			if app := application.Get(); app != nil {
				app.Event.Emit("screenMirror:codec", map[string]interface{}{
					"deviceSn":   deviceSn,
					"transport":  "h264",
					"codecId":    0,
					"width":      displaySize.Width,
					"height":     displaySize.Height,
					"videoScale": h264Opts.Scale,
				})
			}
		} else {
			// 未从 cover_window_size 读到尺寸时异步补查，不阻塞首帧
			go func() {
				if size, err := a.getHarmonyOSDisplaySize(deviceSn); err == nil && size != nil {
					session.mu.Lock()
					if !session.IsStreaming {
						session.mu.Unlock()
						return
					}
					session.DisplaySize = *size
					session.mu.Unlock()
					hub.PublishCodec(deviceSn, "h264", 0, size.Width, size.Height, h264Opts.Scale)
					if app := application.Get(); app != nil {
						app.Event.Emit("screenMirror:codec", map[string]interface{}{
							"deviceSn":   deviceSn,
							"transport":  "h264",
							"codecId":    0,
							"width":      size.Width,
							"height":     size.Height,
							"videoScale": h264Opts.Scale,
						})
					}
				}
			}()
		}

		// 异步并行初始化亮屏保持与独立触摸通道（参考 DevEco Testing：与视频流解耦并行启动）
		go a.initHarmonyMirrorAuxiliaries(session, deviceSn)

		log.Printf("[ScreenMirror] HarmonyOS H.264 mirror started in %v: %s (scale=%d, display=%dx%d)",
			time.Since(tStart), deviceSn, h264Opts.Scale, displaySize.Width, displaySize.Height)

		return map[string]interface{}{
			"success":     true,
			"transport":   session.Transport,
			"wsUrl":       wsURL,
			"videoScale":  h264Opts.Scale,
			"displaySize": displaySize,
		}, nil
	} else {
		log.Printf("[ScreenMirror] H.264 unavailable, fallback to JPEG capture: %v", err)
	}

	// 回退到 JPEG 捕获模式（兼容极老系统或无 H.264 扩展环境）
	if err := hypiumDev.InitDevice(); err != nil {
		hub.UnregisterSession(deviceSn)
		delete(screenMirrorSessions, deviceSn)
		return map[string]interface{}{
			"success": false,
			"error":   fmt.Sprintf("初始化设备失败: %v", err),
		}, err
	}

	rpcClient := hypium.NewRpcClient(hypiumDev)
	screenCapture := hypium.NewScreenCapture(hypiumDev, rpcClient)
	session.rpcClient = rpcClient
	session.screenCapture = screenCapture

	if size, err := a.getHarmonyOSDisplaySize(deviceSn); err == nil && size != nil {
		session.DisplaySize = *size
	}
	if gesture, gestureErr := hypium.NewGestureChannel(hypiumDev); gestureErr != nil {
		log.Printf("[ScreenMirror] GestureChannel unavailable, fallback to uiInput: %v", gestureErr)
	} else {
		session.gesture = gesture
	}

	frameCallback := func(frameData []byte) {
		if hub.PublishJPEGFrame(deviceSn, frameData) {
			return
		}
		app := application.Get()
		if app == nil {
			return
		}
		app.Event.Emit("screenMirror:frame", map[string]interface{}{
			"deviceSn":  deviceSn,
			"transport": "jpeg",
			"data":      base64.StdEncoding.EncodeToString(frameData),
		})
	}
	if err := screenCapture.StartCaptureScreen(scale, frameCallback); err != nil {
		log.Printf("[ScreenMirror] ERROR: StartCaptureScreen failed: %v", err)
		hub.UnregisterSession(deviceSn)
		cleanupHarmonySessionLocked(session)
		delete(screenMirrorSessions, deviceSn)
		return map[string]interface{}{"success": false, "error": fmt.Sprintf("启动屏幕捕获失败: %v", err)}, err
	}

	session.mu.Lock()
	session.Transport = "jpeg"
	session.VideoScale = 1
	session.IsStreaming = true
	displaySize := session.DisplaySize
	session.mu.Unlock()

	hub.PublishCodec(deviceSn, "jpeg", 0, displaySize.Width, displaySize.Height, 1)
	go a.keepHarmonyScreenAwake(session, deviceSn)

	log.Printf("[ScreenMirror] HarmonyOS JPEG fallback started in %v: %s", time.Since(tStart), deviceSn)

	return map[string]interface{}{
		"success":     true,
		"transport":   session.Transport,
		"wsUrl":       wsURL,
		"videoScale":  1,
		"displaySize": displaySize,
	}, nil
}

// initHarmonyMirrorAuxiliaries 后台并行启动亮屏策略和触摸通道，避免拖慢投屏首帧速度。
func (a *App) initHarmonyMirrorAuxiliaries(session *ScreenMirrorSession, deviceSn string) {
	go a.keepHarmonyScreenAwake(session, deviceSn)

	select {
	case <-session.stopChan:
		return
	default:
	}

	gesture, err := hypium.NewGestureChannel(session.device)
	if err != nil {
		log.Printf("[ScreenMirror] Async GestureChannel unavailable, fallback to uiInput: %v", err)
		return
	}

	session.mu.Lock()
	if !session.IsStreaming {
		session.mu.Unlock()
		_ = gesture.Close()
		return
	}
	session.gesture = gesture
	session.mu.Unlock()
	log.Printf("[ScreenMirror] Async GestureChannel ready for device: %s", deviceSn)
}

func (a *App) keepHarmonyScreenAwake(session *ScreenMirrorSession, deviceSn string) {
	select {
	case <-session.stopChan:
		return
	default:
	}
	// 单次 shell 完成超时设置 + 唤醒，并减少一次 hdc 往返
	if _, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceSn, "shell", "power-shell timeout -o 60000; power-shell wakeup"}, 5*time.Second); err != nil {
		return
	}
	session.mu.Lock()
	stillActive := session.IsStreaming
	if stillActive {
		session.powerAwake = true
	}
	session.mu.Unlock()
	if !stillActive {
		_, _ = hdc.ExecuteHdcWithTimeout([]string{"-t", deviceSn, "shell", "power-shell timeout -r"}, 3*time.Second)
	}
}

func cleanupHarmonySessionLocked(session *ScreenMirrorSession) {
	session.mu.Lock()
	defer session.mu.Unlock()

	if session.h264Capture != nil {
		if err := session.h264Capture.Stop(); err != nil {
			log.Printf("[ScreenMirror] H.264 stop failed: %v", err)
		}
		session.h264Capture = nil
	}
	if session.screenCapture != nil {
		if err := session.screenCapture.StopCaptureScreen(); err != nil {
			log.Printf("[ScreenMirror] ERROR: StopCaptureScreen failed for device %s: %v", session.DeviceID, err)
		}
		session.screenCapture = nil
	}
	if session.gesture != nil {
		if err := session.gesture.Close(); err != nil {
			log.Printf("[ScreenMirror] GestureChannel close failed: %v", err)
		}
		session.gesture = nil
	}
	if session.powerAwake {
		_, _ = hdc.ExecuteHdcWithTimeout([]string{"-t", session.DeviceID, "shell", "power-shell timeout -r"}, 3*time.Second)
		session.powerAwake = false
	}
	if session.ticker != nil {
		session.ticker.Stop()
		session.ticker = nil
	}
	if session.stopChan != nil {
		select {
		case <-session.stopChan:
		default:
			close(session.stopChan)
		}
	}
	session.IsStreaming = false
	if session.tempDir != "" {
		_ = os.RemoveAll(session.tempDir)
		session.tempDir = ""
	}
	if session.device != nil {
		_ = session.device.Close()
		session.device = nil
	}
	session.rpcClient = nil
}

// RequestScreenMirrorIDR 允许前端在需要时主动请求设备发送 H.264 关键帧。
func (a *App) RequestScreenMirrorIDR(deviceSn string) bool {
	screenMirrorMutex.RLock()
	session := screenMirrorSessions[deviceSn]
	screenMirrorMutex.RUnlock()
	if session == nil {
		return false
	}
	session.mu.Lock()
	h264 := session.h264Capture
	session.mu.Unlock()
	if h264 == nil {
		return false
	}
	h264.RequestIDRFrame()
	return true
}

// StopAllHarmonyScreenMirrors 在应用退出时统一清理所有 HarmonyOS 投屏会话与设备端进程。
func (a *App) StopAllHarmonyScreenMirrors() {
	screenMirrorMutex.Lock()
	sessions := make([]*ScreenMirrorSession, 0, len(screenMirrorSessions))
	for sn, sess := range screenMirrorSessions {
		sessions = append(sessions, sess)
		delete(screenMirrorSessions, sn)
	}
	screenMirrorMutex.Unlock()

	hub := getMirrorWSHub()
	for _, sess := range sessions {
		hub.UnregisterSession(sess.DeviceID)
		cleanupHarmonySessionLocked(sess)
	}
}

// StopScreenMirror 停止投屏
func (a *App) StopScreenMirror(deviceSn string) (map[string]interface{}, error) {
	log.Printf("[ScreenMirror] StopScreenMirror called for device: %s", deviceSn)

	platform := deviceManager.GetDevicePlatform(deviceSn)
	log.Printf("[ScreenMirror] Device platform: %s", platform)

	if platform == device.PlatformAndroid {
		return a.stopAndroidScreenMirror(deviceSn)
	}

	return a.stopHarmonyOSScreenMirror(deviceSn)
}

// stopAndroidScreenMirror 停止 Android 设备投屏
func (a *App) stopAndroidScreenMirror(deviceSn string) (map[string]interface{}, error) {
	log.Printf("[ScreenMirror] Stopping Android screen mirror: %s", deviceSn)

	markAndroidStreaming(deviceSn, false)
	manager := scrcpy.GetManager()
	clipboardMirrorMu.Lock()
	keep := clipKeepSn == deviceSn && time.Since(clipLastOp) < clipKeepIdle
	clipboardMirrorMu.Unlock()
	if keep && manager.IsRunning(deviceSn) {
		resumeClipDrainIfKept(deviceSn)
		log.Printf("[ScreenMirror] Android screen mirror stopped, clipboard session kept: %s", deviceSn)
		return map[string]interface{}{"success": true}, nil
	}
	if err := manager.StopMirror(deviceSn); err != nil {
		log.Printf("[ScreenMirror] Error stopping Android mirror: %v", err)
		return map[string]interface{}{
			"success": false,
			"error":   err.Error(),
		}, err
	}

	log.Printf("[ScreenMirror] Android screen mirror stopped successfully: %s", deviceSn)
	return map[string]interface{}{"success": true}, nil
}

// stopHarmonyOSScreenMirror 停止 HarmonyOS 设备投屏
func (a *App) stopHarmonyOSScreenMirror(deviceSn string) (map[string]interface{}, error) {
	log.Printf("[ScreenMirror] Stopping HarmonyOS screen mirror: %s", deviceSn)

	screenMirrorMutex.Lock()
	session, ok := screenMirrorSessions[deviceSn]
	if ok {
		delete(screenMirrorSessions, deviceSn)
	}
	screenMirrorMutex.Unlock()

	getMirrorWSHub().UnregisterSession(deviceSn)

	if !ok {
		log.Printf("[ScreenMirror] WARNING: Session not found for device: %s", deviceSn)
		return map[string]interface{}{
			"success": true,
		}, nil
	}

	cleanupHarmonySessionLocked(session)
	log.Printf("[ScreenMirror] HarmonyOS screen mirror stopped successfully: %s", deviceSn)

	return map[string]interface{}{
		"success": true,
	}, nil
}

// GetDisplaySize 获取屏幕尺寸
func (a *App) GetDisplaySize(deviceSn string) (*DisplaySize, error) {
	platform := deviceManager.GetDevicePlatform(deviceSn)

	if platform == device.PlatformAndroid {
		return a.getAndroidDisplaySize(deviceSn)
	}

	return a.getHarmonyOSDisplaySize(deviceSn)
}

// getAndroidDisplaySize 获取 Android 设备屏幕尺寸
func (a *App) getAndroidDisplaySize(deviceSn string) (*DisplaySize, error) {
	// 使用 adb shell wm size 获取屏幕尺寸
	result, err := adb.ExecuteAdb([]string{"-s", deviceSn, "shell", "wm", "size"})
	if err == nil && result.Success && result.Output != "" {
		log.Printf("[GetDisplaySize] Android wm size 输出: %s", result.Output)
		re := regexp.MustCompile(`(\d+)x(\d+)`)
		matches := re.FindStringSubmatch(result.Output)
		if len(matches) >= 3 {
			var width, height int
			fmt.Sscanf(matches[1], "%d", &width)
			fmt.Sscanf(matches[2], "%d", &height)
			if width > 0 && height > 0 {
				log.Printf("[GetDisplaySize] Android 使用 wm size 获取尺寸: %dx%d", width, height)
				return &DisplaySize{
					Width:  width,
					Height: height,
				}, nil
			}
		}
	}

	log.Printf("[GetDisplaySize] Android 获取尺寸失败，返回默认尺寸 1080x1920")
	return &DisplaySize{
		Width:  1080,
		Height: 1920,
	}, nil
}

// getHarmonyOSDisplaySize 获取 HarmonyOS 设备屏幕尺寸
func (a *App) getHarmonyOSDisplaySize(deviceSn string) (*DisplaySize, error) {
	// 方法1：优先使用 param 命令获取 cover_window_size
	// hdc -t <deviceSn> shell param get const.product.cover_window_size
	// 输出格式: x1,y1,x2,y2（例如：806,0,1260,2720），提取最后两位作为宽高
	result, err := hdc.ExecuteHdc([]string{"-t", deviceSn, "shell", "param", "get", "const.product.cover_window_size"})
	if err == nil && result.Success && result.Output != "" {
		log.Printf("[GetDisplaySize] param 输出: %s", result.Output)
		// 解析输出格式: x1,y1,x2,y2（例如：806,0,1260,2720）
		output := strings.TrimSpace(result.Output)
		parts := strings.Split(output, ",")
		if len(parts) >= 4 {
			var width, height int
			fmt.Sscanf(strings.TrimSpace(parts[2]), "%d", &width)
			fmt.Sscanf(strings.TrimSpace(parts[3]), "%d", &height)
			if width > 0 && height > 0 {
				log.Printf("[GetDisplaySize] 使用 param get const.product.cover_window_size 获取尺寸: %dx%d", width, height)
				return &DisplaySize{
					Width:  width,
					Height: height,
				}, nil
			}
		}
	}

	// 方法2：回退到 hidumper 命令
	// hdc -t <deviceSn> shell hidumper -s DisplayManagerService -a '-a'
	result2, err := hdc.ExecuteHdc([]string{"-t", deviceSn, "shell", "hidumper", "-s", "DisplayManagerService", "-a", "-a"})
	if err == nil && result2.Success && result2.Output != "" {
		// 解析输出格式:
		// Density:                      3.25
		// Bounds<L,T,W,H>:              0, 0, 1260, 2720,

		lines := strings.Split(result2.Output, "\n")
		var width, height int

		for _, line := range lines {
			line = strings.TrimSpace(line)
			if strings.HasPrefix(line, "Bounds<L,T,W,H>:") {
				// 提取 "0, 0, 1260, 2720" 中的后两个数字
				boundsStr := strings.TrimPrefix(line, "Bounds<L,T,W,H>:")
				boundsStr = strings.TrimSpace(boundsStr)
				parts := strings.Split(boundsStr, ",")
				if len(parts) >= 4 {
					fmt.Sscanf(strings.TrimSpace(parts[2]), "%d", &width)
					fmt.Sscanf(strings.TrimSpace(parts[3]), "%d", &height)
					if width > 0 && height > 0 {
						log.Printf("[GetDisplaySize] 使用 hidumper 获取尺寸: %dx%d", width, height)
						return &DisplaySize{
							Width:  width,
							Height: height,
						}, nil
					}
				}
			}
		}
	}

	// 方法3：回退到 wm size 命令
	// hdc -t <deviceSn> shell wm size
	result3, err := hdc.ExecuteHdc([]string{"-t", deviceSn, "shell", "wm", "size"})
	if err == nil && result3.Success && result3.Output != "" {
		log.Printf("[GetDisplaySize] wm size 输出: %s", result3.Output)
		// 解析输出格式: Physical size: 1080x1920 或类似格式
		re := regexp.MustCompile(`(\d+)x(\d+)`)
		matches := re.FindStringSubmatch(result3.Output)
		if len(matches) >= 3 {
			var width, height int
			fmt.Sscanf(matches[1], "%d", &width)
			fmt.Sscanf(matches[2], "%d", &height)
			if width > 0 && height > 0 {
				log.Printf("[GetDisplaySize] 使用 wm size 获取尺寸: %dx%d", width, height)
				return &DisplaySize{
					Width:  width,
					Height: height,
				}, nil
			}
		}
	}

	log.Printf("[GetDisplaySize] 所有方法都失败，返回默认尺寸 1080x1920")
	// 如果所有方法都失败，返回默认尺寸
	return &DisplaySize{
		Width:  1080,
		Height: 1920,
	}, nil
}

// emitFrame 发送视频帧到前端（内部方法）
func emitFrame(ctx context.Context, deviceSn string, frameData []byte) {
	base64Data := base64.StdEncoding.EncodeToString(frameData)
	app := application.Get()
	if app != nil {
		app.Event.Emit("screenMirror:frame", map[string]interface{}{
			"deviceSn": deviceSn,
			"data":     base64Data,
		})
	}
}

// emitError 发送错误到前端（内部方法）
func emitError(ctx context.Context, deviceSn string, errorMsg string) {
	app := application.Get()
	if app != nil {
		app.Event.Emit("screenMirror:error", map[string]interface{}{
			"deviceSn": deviceSn,
			"error":    errorMsg,
		})
	}
}
