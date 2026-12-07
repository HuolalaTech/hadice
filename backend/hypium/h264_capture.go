package hypium

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/hex"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"Hadice/backend/hdc"
	"Hadice/backend/hypium/scrcpyproto"
	"Hadice/backend/scrcpy"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/keepalive"
)

const (
	harmonyScreenExtension      = "libscreen_casting.z.so"
	harmonyScreenRemote         = "/data/local/tmp/" + harmonyScreenExtension
	harmonyScreenPort           = 5000
	harmonyScreenDefaultFPS     = 60
	harmonyScreenDefaultBitRate = 30 * 1024 * 1024
	harmonyScreenIFrameInterval = 2000 // ms，与 DevEco Testing 流畅模式一致，避免高频 I 帧造成码率波动
	harmonyScreenRepeatInterval = 33   // ms，与 DevEco Testing 流畅模式一致
	harmonyMaxGRPCMsgSize       = 64 * 1024 * 1024
	harmonyFrameQueueSize       = 60
	harmonyKeyframeDrainAt      = 4
)

// H264Options 控制 HarmonyOS 录屏扩展的编码参数。
type H264Options struct {
	Scale          int // 1 = 原生分辨率，2 = 1/2 分辨率
	FrameRate      int
	BitRate        int
	IFrameInterval int
	RepeatInterval int
	EncodeType     int
	ScreenID       int
}

// H264OptionsFromQuality 将前端视频质量设置（0.2~0.9）映射为 HarmonyOS H.264 编码参数。
// 高质量档（>=0.6，含默认 0.9）保持原生 1:1 分辨率并按档位分配高码率；低质量档降为 1/2 分辨率以降低带宽与解码开销。
func H264OptionsFromQuality(quality float64) H264Options {
	opts := H264Options{
		Scale:          1,
		FrameRate:      harmonyScreenDefaultFPS,
		BitRate:        harmonyScreenDefaultBitRate,
		IFrameInterval: harmonyScreenIFrameInterval,
		RepeatInterval: harmonyScreenRepeatInterval,
		EncodeType:     0,
		ScreenID:       0,
	}
	if quality <= 0 {
		return opts
	}
	switch {
	case quality >= 0.85:
		opts.Scale = 1
		opts.BitRate = 30 * 1024 * 1024
	case quality >= 0.75:
		opts.Scale = 1
		opts.BitRate = 24 * 1024 * 1024
	case quality >= 0.65:
		opts.Scale = 1
		opts.BitRate = 18 * 1024 * 1024
	case quality >= 0.60:
		opts.Scale = 1
		opts.BitRate = 14 * 1024 * 1024
	case quality >= 0.45:
		opts.Scale = 2
		opts.BitRate = 12 * 1024 * 1024
	case quality >= 0.35:
		opts.Scale = 2
		opts.BitRate = 10 * 1024 * 1024
	default:
		opts.Scale = 2
		opts.BitRate = 8 * 1024 * 1024
	}
	return opts
}

// HarmonyDeviceProbe 单次 hdc shell 合并探测结果。
type HarmonyDeviceProbe struct {
	UiTestVersion string
	UseUnixSocket bool
	RemoteMD5     string
	CoverWidth    int
	CoverHeight   int
	IsCloudDevice bool
	RunningPIDs   []string
}

type H264Frame struct {
	Data       []byte
	IsConfig   bool
	IsKeyframe bool
	Width      int
	Height     int
	PTS        int64
}

type localMD5CacheEntry struct {
	size    int64
	modTime int64
	md5Hex  string
}

var (
	localServerMD5Cache sync.Map // path -> localMD5CacheEntry
	knownGoodServerSO   sync.Map // deviceSn -> basename of working .so
)

// H264Capture 管理 HarmonyOS 录屏扩展及 ScrcpyService gRPC 流。
type H264Capture struct {
	device           *Device
	options          H264Options
	probe            HarmonyDeviceProbe
	localPort        int
	remoteAddr       string
	useUnixSocket    bool
	activeSOPath     string
	usedCachedRemote bool
	conn             *grpc.ClientConn
	client           scrcpyproto.ScrcpyServiceClient
	streamCtx        context.Context
	cancel           context.CancelFunc
	dispatchStop     chan struct{}
	queue            chan H264Frame
	callback         func(H264Frame)
	onError          func(error)
	mu               sync.Mutex
	queueMu          sync.Mutex
	droppingUntilIDR bool
	stopped          bool
	lastSPS          []byte
	lastPPS          []byte
	startedAt        time.Time
	framesReceived   atomic.Int64
	lastIDRRequestNs atomic.Int64
}

func NewH264Capture(device *Device) *H264Capture {
	return NewH264CaptureWithOptions(device, H264OptionsFromQuality(0.9))
}

func NewH264CaptureWithOptions(device *Device, opts H264Options) *H264Capture {
	if opts.Scale <= 0 {
		opts.Scale = 1
	}
	if opts.FrameRate <= 0 {
		opts.FrameRate = harmonyScreenDefaultFPS
	}
	if opts.BitRate <= 0 {
		opts.BitRate = harmonyScreenDefaultBitRate
	}
	if opts.IFrameInterval <= 0 {
		opts.IFrameInterval = harmonyScreenIFrameInterval
	}
	if opts.RepeatInterval <= 0 {
		opts.RepeatInterval = harmonyScreenRepeatInterval
	}
	return &H264Capture{
		device:       device,
		options:      opts,
		dispatchStop: make(chan struct{}),
		queue:        make(chan H264Frame, harmonyFrameQueueSize),
	}
}

func (c *H264Capture) SetErrorCallback(onError func(error)) {
	c.mu.Lock()
	c.onError = onError
	c.mu.Unlock()
}

func (c *H264Capture) Options() H264Options {
	return c.options
}

func (c *H264Capture) ProbeResult() HarmonyDeviceProbe {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.probe
}

// ProbeHarmonyDevice 通过单次 hdc shell 批量采集 uitest 版本、扩展 MD5、屏幕尺寸、云机标识及残留进程 PID。
func ProbeHarmonyDevice(deviceSn string) (HarmonyDeviceProbe, error) {
	script := fmt.Sprintf(
		`echo "VER:$(/system/bin/uitest --version 2>/dev/null | tail -n 1)"; `+
			`echo "MD5:$(md5sum %s 2>/dev/null)"; `+
			`echo "SIZE:$(param get const.product.cover_window_size 2>/dev/null)"; `+
			`if [ -f /system/lib64/libCPHMediaEngine.z.so ]; then echo "CLOUD:1"; else echo "CLOUD:0"; fi; `+
			`ps -ef 2>/dev/null | grep "%s" | grep -v grep | while read u p rest; do echo "PID:$p"; done`,
		harmonyScreenRemote, harmonyScreenExtension,
	)
	result, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceSn, "shell", script}, 8*time.Second)
	if err != nil {
		return HarmonyDeviceProbe{}, fmt.Errorf("探测 HarmonyOS 设备失败: %w", err)
	}
	return parseHarmonyDeviceProbe(result.Output), nil
}

func parseHarmonyDeviceProbe(output string) HarmonyDeviceProbe {
	var probe HarmonyDeviceProbe
	for _, rawLine := range strings.Split(output, "\n") {
		line := strings.TrimSpace(rawLine)
		switch {
		case strings.HasPrefix(line, "VER:"):
			probe.UiTestVersion = strings.TrimSpace(strings.TrimPrefix(line, "VER:"))
		case strings.HasPrefix(line, "MD5:"):
			md5Field := strings.Fields(strings.TrimSpace(strings.TrimPrefix(line, "MD5:")))
			if len(md5Field) > 0 && len(md5Field[0]) == 32 && isHexString(md5Field[0]) {
				probe.RemoteMD5 = strings.ToLower(md5Field[0])
			}
		case strings.HasPrefix(line, "SIZE:"):
			sizeStr := strings.TrimSpace(strings.TrimPrefix(line, "SIZE:"))
			parts := strings.Split(sizeStr, ",")
			if len(parts) >= 4 {
				var w, h int
				fmt.Sscanf(strings.TrimSpace(parts[2]), "%d", &w)
				fmt.Sscanf(strings.TrimSpace(parts[3]), "%d", &h)
				if w > 0 && h > 0 {
					probe.CoverWidth = w
					probe.CoverHeight = h
				}
			}
		case line == "CLOUD:1":
			probe.IsCloudDevice = true
		case strings.HasPrefix(line, "PID:"):
			pid := strings.TrimSpace(strings.TrimPrefix(line, "PID:"))
			if pid != "" {
				probe.RunningPIDs = append(probe.RunningPIDs, pid)
			}
		}
	}
	probe.UseUnixSocket = compareVersion(probe.UiTestVersion, "6.0.2.1") > 0
	return probe
}

func isHexString(s string) bool {
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')) {
			return false
		}
	}
	return len(s) > 0
}

func findScreenMirrorDirs() []string {
	var dirs []string
	seen := make(map[string]struct{})
	addDir := func(d string) {
		if d == "" {
			return
		}
		abs, err := filepath.Abs(d)
		if err == nil {
			d = abs
		}
		if _, ok := seen[d]; ok {
			return
		}
		if info, err := os.Stat(d); err == nil && info.IsDir() {
			seen[d] = struct{}{}
			dirs = append(dirs, d)
		}
	}

	if resourcesDir := hdc.GetResourcesDir(); resourcesDir != "" {
		addDir(filepath.Join(resourcesDir, "screen-mirror"))
	}
	if cwd, err := os.Getwd(); err == nil {
		addDir(filepath.Join(cwd, "assets", runtime.GOOS, runtime.GOARCH, "bin", "screen-mirror"))
	}
	return dirs
}

// findServerCandidates 根据设备类型与 uitest 版本返回按优先级从新到旧排序的录屏扩展 .so 候选列表。
func (c *H264Capture) findServerCandidates(useUnixSocket, isCloud bool) []string {
	dirs := findScreenMirrorDirs()
	if len(dirs) == 0 {
		return nil
	}

	// 参考 DevEco Testing HosRemoteDevice.java 的版本矩阵顺序（新版本优先）
	var preferred []string
	if isCloud {
		preferred = append(preferred, "libscrcpy_server_emulator.z.so")
	}
	if useUnixSocket {
		preferred = append(preferred,
			"libscrcpy_server_unix_6.9-20260801.z.so",
			"libscrcpy_server_unix_6.8-20260801.z.so",
			"libscrcpy_server_unix_6.5-20260313.z.so",
			"libscrcpy_server_unix_6.4-20260113.z.so",
			"libscrcpy_server_unix_6.3.1-20260113.z.so",
		)
	} else {
		preferred = append(preferred,
			"libscrcpy_server_5.10-20260114.z.so",
			"libscrcpy_server3.z.so",
			"libscrcpy_server2.z.so",
			"libscrcpy_server.z.so",
			"libscrcpy_server1.z.so",
			"libscrcpy_server_old.z.so",
		)
	}

	// 若该设备此前已验证通过某个 .so，放到首选位置
	if cachedName, ok := knownGoodServerSO.Load(c.device.deviceSn); ok {
		if name, ok := cachedName.(string); ok && name != "" {
			if (useUnixSocket && strings.Contains(name, "unix")) || (!useUnixSocket && !strings.Contains(name, "unix")) {
				preferred = append([]string{name}, preferred...)
			}
		}
	}

	var result []string
	seenNames := make(map[string]struct{})
	addIfExists := func(name string) {
		if _, ok := seenNames[name]; ok {
			return
		}
		for _, dir := range dirs {
			fullPath := filepath.Join(dir, name)
			if info, err := os.Stat(fullPath); err == nil && !info.IsDir() {
				seenNames[name] = struct{}{}
				result = append(result, fullPath)
				return
			}
		}
	}

	for _, name := range preferred {
		addIfExists(name)
	}

	// 自动兜底发现目录中新增的同模式 .so（如未来新增 unix_6.6 等）
	var extras []string
	for _, dir := range dirs {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if entry.IsDir() {
				continue
			}
			name := entry.Name()
			if !strings.HasPrefix(name, "libscrcpy_server") || !strings.HasSuffix(name, ".so") {
				continue
			}
			if _, ok := seenNames[name]; ok {
				continue
			}
			isUnixSO := strings.Contains(name, "unix")
			isEmulatorSO := strings.Contains(name, "emulator")
			if isEmulatorSO && !isCloud {
				continue
			}
			if useUnixSocket != isUnixSO {
				continue
			}
			extras = append(extras, name)
		}
	}
	sort.Sort(sort.Reverse(sort.StringSlice(extras)))
	for _, name := range extras {
		addIfExists(name)
	}

	return result
}

func computeFileMD5(path string) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if cached, ok := localServerMD5Cache.Load(path); ok {
		entry := cached.(localMD5CacheEntry)
		if entry.size == info.Size() && entry.modTime == info.ModTime().UnixNano() {
			return entry.md5Hex, nil
		}
	}
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := md5.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	sum := hex.EncodeToString(h.Sum(nil))
	localServerMD5Cache.Store(path, localMD5CacheEntry{
		size:    info.Size(),
		modTime: info.ModTime().UnixNano(),
		md5Hex:  sum,
	})
	return sum, nil
}

func (c *H264Capture) extensionStartCommand() string {
	return fmt.Sprintf(
		"/system/bin/uitest start-daemon singleness --extension-name %s -scale %d -frameRate %d -bitRate %d -p %d -screenId %d -encodeType %d -iFrameInterval %d -repeatInterval %d",
		harmonyScreenExtension,
		c.options.Scale,
		c.options.FrameRate,
		c.options.BitRate,
		harmonyScreenPort,
		c.options.ScreenID,
		c.options.EncodeType,
		c.options.IFrameInterval,
		c.options.RepeatInterval,
	)
}

// startExtensionInShell 在单次 hdc shell 中完成清理旧进程、唤醒屏幕、启动扩展及高频轮询就绪，省去数十次 hdc 进程创建开销。
// alreadyProbedClean 为 true 表示刚通过 ProbeHarmonyDevice 确认无残留进程，可跳过重复的 ps 扫描以进一步缩短热启动耗时。
func (c *H264Capture) startExtensionInShell(stalePIDs []string, useUnixSocket bool, alreadyProbedClean bool) error {
	var b strings.Builder
	if len(stalePIDs) > 0 {
		b.WriteString("kill -9 ")
		b.WriteString(strings.Join(stalePIDs, " "))
		b.WriteString(" 2>/dev/null; ")
	} else if !alreadyProbedClean {
		// 防御性清理可能残留的同名扩展进程
		b.WriteString(fmt.Sprintf(`for p in $(ps -ef 2>/dev/null | grep "%s" | grep -v grep | while read u pid rest; do echo $pid; done); do kill -9 "$p" 2>/dev/null; done; `, harmonyScreenExtension))
	}

	// 与 DevEco Testing 一致：异步唤醒屏幕（0 额外往返耗时），避免息屏/静态画面导致 RenderService 延迟输出首帧
	b.WriteString("power-shell wakeup >/dev/null 2>&1 & ")
	b.WriteString(c.extensionStartCommand())
	b.WriteString(" >/dev/null 2>&1 & ")

	if useUnixSocket {
		// 最多等待 2.5s（50 * 50ms）；超过 400ms 后若扩展进程已退出则立即失败，避免干等超时
		b.WriteString(fmt.Sprintf(
			`i=0; while [ $i -lt 50 ]; do `+
				`if grep -q scrcpy_grpc_socket /proc/net/unix 2>/dev/null; then echo READY; exit 0; fi; `+
				`if [ $i -ge 8 ]; then ps -ef 2>/dev/null | grep "%s" | grep -v grep >/dev/null 2>&1 || { echo EXITED; exit 1; }; fi; `+
				`sleep 0.05; i=$((i+1)); done; echo TIMEOUT`,
			harmonyScreenExtension,
		))
	} else {
		portHex := fmt.Sprintf(":%04X", harmonyScreenPort)
		b.WriteString(fmt.Sprintf(
			`i=0; while [ $i -lt 50 ]; do `+
				`if grep -qi "%s" /proc/net/tcp /proc/net/tcp6 2>/dev/null; then echo READY; exit 0; fi; `+
				`if [ $i -ge 8 ]; then ps -ef 2>/dev/null | grep "%s" | grep -v grep >/dev/null 2>&1 || { echo EXITED; exit 1; }; fi; `+
				`sleep 0.05; i=$((i+1)); done; `+
				`ps -ef 2>/dev/null | grep "%s" | grep -v grep >/dev/null 2>&1 && echo READY || echo TIMEOUT`,
			portHex, harmonyScreenExtension, harmonyScreenExtension,
		))
	}

	result, err := hdc.ExecuteHdcWithTimeout([]string{"-t", c.device.deviceSn, "shell", b.String()}, 8*time.Second)
	if err != nil {
		if result != nil && strings.Contains(result.Output, "EXITED") {
			return fmt.Errorf("录屏扩展进程启动后立即退出")
		}
		return fmt.Errorf("启动 H.264 录屏扩展失败: %w", err)
	}
	if strings.Contains(result.Output, "READY") {
		return nil
	}
	if strings.Contains(result.Output, "EXITED") {
		return fmt.Errorf("录屏扩展进程启动后立即退出")
	}
	return fmt.Errorf("等待 H.264 录屏扩展就绪超时: %s", result.Output)
}

func (c *H264Capture) pushAndStartCandidate(candidatePath string, stalePIDs []string, useUnixSocket bool) error {
	// HarmonyOS 上覆写已执行过的 .so 可能报 operation not permitted，必须先杀进程并删除旧文件
	cleanupCmd := fmt.Sprintf(
		`for p in $(ps -ef 2>/dev/null | grep "%s" | grep -v grep | while read u pid rest; do echo $pid; done); do kill -9 "$p" 2>/dev/null; done; rm -f %s`,
		harmonyScreenExtension, harmonyScreenRemote,
	)
	if len(stalePIDs) > 0 {
		cleanupCmd = fmt.Sprintf("kill -9 %s 2>/dev/null; rm -f %s", strings.Join(stalePIDs, " "), harmonyScreenRemote)
	}
	_, _ = hdc.ExecuteHdcWithTimeout([]string{"-t", c.device.deviceSn, "shell", cleanupCmd}, 5*time.Second)

	if err := c.device.pushFile(candidatePath, harmonyScreenRemote); err != nil {
		return fmt.Errorf("推送 %s 失败: %w", filepath.Base(candidatePath), err)
	}
	return c.startExtensionInShell(nil, useUnixSocket, true)
}

func (c *H264Capture) stopExtension() {
	cmd := fmt.Sprintf(
		`for p in $(ps -ef 2>/dev/null | grep "%s" | grep -v grep | while read u pid rest; do echo $pid; done); do kill -9 "$p" 2>/dev/null; done`,
		harmonyScreenExtension,
	)
	_, _ = hdc.ExecuteHdcWithTimeout([]string{"-t", c.device.deviceSn, "shell", cmd}, 5*time.Second)
}

func (c *H264Capture) connectGRPC(useUnixSocket bool) (*grpc.ClientConn, scrcpyproto.ScrcpyServiceClient, scrcpyproto.ScrcpyService_OnStartClient, context.Context, context.CancelFunc, int, string, error) {
	remoteAddr := "localabstract:scrcpy_grpc_socket"
	if !useUnixSocket {
		remoteAddr = fmt.Sprintf("tcp:%d", harmonyScreenPort)
	}
	port, err := c.device.getFreePort()
	if err != nil {
		return nil, nil, nil, nil, nil, 0, "", err
	}
	if err := c.device.createForward(fmt.Sprintf("tcp:%d", port), remoteAddr); err != nil {
		return nil, nil, nil, nil, nil, 0, "", err
	}

	address := fmt.Sprintf("127.0.0.1:%d", port)
	dialCtx, dialCancel := context.WithTimeout(context.Background(), 4*time.Second)
	grpcConn, err := grpc.DialContext(
		dialCtx,
		address,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithBlock(),
		grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(harmonyMaxGRPCMsgSize)),
		grpc.WithKeepaliveParams(keepalive.ClientParameters{
			Time:                10 * time.Second,
			Timeout:             3 * time.Second,
			PermitWithoutStream: true,
		}),
	)
	dialCancel()
	if err != nil {
		_ = c.device.removeForward(fmt.Sprintf("tcp:%d", port), remoteAddr)
		return nil, nil, nil, nil, nil, 0, "", fmt.Errorf("连接 H.264 gRPC 服务失败: %w", err)
	}

	client := scrcpyproto.NewScrcpyServiceClient(grpcConn)
	ctx, cancel := context.WithCancel(context.Background())
	stream, err := client.OnStart(ctx, &scrcpyproto.Empty{})
	if err != nil {
		cancel()
		_ = grpcConn.Close()
		_ = c.device.removeForward(fmt.Sprintf("tcp:%d", port), remoteAddr)
		return nil, nil, nil, nil, nil, 0, "", fmt.Errorf("启动 H.264 gRPC 流失败: %w", err)
	}
	return grpcConn, client, stream, ctx, cancel, port, remoteAddr, nil
}

// waitFirstFrameOrTimeout 启动 gRPC 流并验证设备端编码器确实产生首帧（防止 .so ABI 不兼容导致 CreateVirtualScreen 静默失败）。
// 一旦收到首帧即立刻返回（兼容 .so 通常 <150ms），避免无效干等。
func (c *H264Capture) connectAndVerifyFirstFrame(useUnixSocket bool, verifyTimeout time.Duration) (*grpc.ClientConn, scrcpyproto.ScrcpyServiceClient, scrcpyproto.ScrcpyService_OnStartClient, context.Context, context.CancelFunc, int, string, []byte, error) {
	grpcConn, client, stream, ctx, cancel, port, remoteAddr, err := c.connectGRPC(useUnixSocket)
	if err != nil {
		return nil, nil, nil, nil, nil, 0, "", nil, err
	}

	type firstRecv struct {
		data []byte
		err  error
	}
	firstCh := make(chan firstRecv, 1)
	go func() {
		for {
			reply, recvErr := stream.Recv()
			if recvErr != nil {
				firstCh <- firstRecv{err: recvErr}
				return
			}
			value, ok := reply.GetPayload()["data"]
			if ok && value != nil && len(value.GetValBytes()) > 0 {
				firstCh <- firstRecv{data: append([]byte(nil), value.GetValBytes()...)}
				return
			}
		}
	}()

	// 若 180ms 仍未出首帧，主动请求一次 IDR；若 450ms 仍未出首帧（常见于亮屏完全静态画面，RenderService 不主动送帧），
	// 参考 DevEco Testing MyWebSocketServer.onReady 触发一次无害的 2px 鼠标移动 + 唤醒以促发合成首帧。
	nudgeTimer := time.NewTimer(180 * time.Millisecond)
	defer nudgeTimer.Stop()
	refreshTimer := time.NewTimer(450 * time.Millisecond)
	defer refreshTimer.Stop()
	timeoutTimer := time.NewTimer(verifyTimeout)
	defer timeoutTimer.Stop()

	for {
		select {
		case res := <-firstCh:
			if res.err != nil {
				cancel()
				_ = grpcConn.Close()
				_ = c.device.removeForward(fmt.Sprintf("tcp:%d", port), remoteAddr)
				return nil, nil, nil, nil, nil, 0, "", nil, fmt.Errorf("H.264 流首帧读取失败: %w", res.err)
			}
			return grpcConn, client, stream, ctx, cancel, port, remoteAddr, res.data, nil
		case <-nudgeTimer.C:
			go func() {
				reqCtx, reqCancel := context.WithTimeout(context.Background(), 1*time.Second)
				defer reqCancel()
				_, _ = client.OnRequestIDRFrame(reqCtx, &scrcpyproto.Empty{})
			}()
		case <-refreshTimer.C:
			go func() {
				_, _ = hdc.ExecuteHdcWithTimeout(
					[]string{"-t", c.device.deviceSn, "shell", "power-shell wakeup >/dev/null 2>&1; uinput -M -m 10 10 12 10 100 >/dev/null 2>&1"},
					2*time.Second,
				)
				reqCtx, reqCancel := context.WithTimeout(context.Background(), 1*time.Second)
				defer reqCancel()
				_, _ = client.OnRequestIDRFrame(reqCtx, &scrcpyproto.Empty{})
			}()
		case <-timeoutTimer.C:
			cancel()
			_ = grpcConn.Close()
			_ = c.device.removeForward(fmt.Sprintf("tcp:%d", port), remoteAddr)
			return nil, nil, nil, nil, nil, 0, "", nil, fmt.Errorf("等待 H.264 首帧超时 (%v)，可能存在扩展 ABI 不兼容", verifyTimeout)
		}
	}
}

type verifiedStreamResult struct {
	grpcConn   *grpc.ClientConn
	client     scrcpyproto.ScrcpyServiceClient
	stream     scrcpyproto.ScrcpyService_OnStartClient
	ctx        context.Context
	cancel     context.CancelFunc
	port       int
	remoteAddr string
	firstRaw   []byte
}

func (c *H264Capture) startAndVerifyCandidates(probe HarmonyDeviceProbe) (*verifiedStreamResult, error) {
	candidates := c.findServerCandidates(probe.UseUnixSocket, probe.IsCloudDevice)
	if len(candidates) == 0 {
		return nil, fmt.Errorf("未找到兼容的 HarmonyOS H.264 录屏扩展 (unix=%v)", probe.UseUnixSocket)
	}

	md5ToPath := make(map[string]string, len(candidates))
	for _, path := range candidates {
		if sum, err := computeFileMD5(path); err == nil {
			md5ToPath[sum] = path
		}
	}

	var (
		res       verifiedStreamResult
		failedMD5 string
		lastErr   error
	)

	// 1. 快速路径：设备端已有同模式已知 .so 缓存，免推送直接启动并验证首帧
	if probe.RemoteMD5 != "" {
		if matchedPath, ok := md5ToPath[probe.RemoteMD5]; ok {
			t0 := time.Now()
			if err := c.startExtensionInShell(probe.RunningPIDs, probe.UseUnixSocket, len(probe.RunningPIDs) == 0); err == nil {
				var verifyErr error
				res.grpcConn, res.client, res.stream, res.ctx, res.cancel, res.port, res.remoteAddr, res.firstRaw, verifyErr = c.connectAndVerifyFirstFrame(probe.UseUnixSocket, 2500*time.Millisecond)
				if verifyErr == nil {
					c.activeSOPath = matchedPath
					c.usedCachedRemote = true
					knownGoodServerSO.Store(c.device.deviceSn, filepath.Base(matchedPath))
					log.Printf("[H264Capture] 命中缓存 %s 并出首帧，耗时 %v", filepath.Base(matchedPath), time.Since(t0))
					return &res, nil
				}
				log.Printf("[H264Capture] 缓存扩展 %s 未出首帧，自动切换候选: %v", filepath.Base(matchedPath), verifyErr)
				c.stopExtension()
				failedMD5 = probe.RemoteMD5
				probe.RunningPIDs = nil
				lastErr = verifyErr
			} else {
				log.Printf("[H264Capture] 缓存扩展 %s 启动失败，轮询其他候选: %v", filepath.Base(matchedPath), err)
				failedMD5 = probe.RemoteMD5
				probe.RunningPIDs = nil
				lastErr = err
			}
		}
	}

	// 2. 候选轮询路径：按版本优先级依次推送、启动并验证首帧
	for _, path := range candidates {
		sum, _ := computeFileMD5(path)
		if failedMD5 != "" && sum == failedMD5 {
			continue
		}
		t0 := time.Now()
		log.Printf("[H264Capture] 尝试推送并验证 %s (unix=%v)", filepath.Base(path), probe.UseUnixSocket)
		if err := c.pushAndStartCandidate(path, probe.RunningPIDs, probe.UseUnixSocket); err != nil {
			log.Printf("[H264Capture] 候选 %s 启动失败: %v", filepath.Base(path), err)
			lastErr = err
			probe.RunningPIDs = nil
			continue
		}
		probe.RunningPIDs = nil
		var verifyErr error
		res.grpcConn, res.client, res.stream, res.ctx, res.cancel, res.port, res.remoteAddr, res.firstRaw, verifyErr = c.connectAndVerifyFirstFrame(probe.UseUnixSocket, 1600*time.Millisecond)
		if verifyErr != nil {
			log.Printf("[H264Capture] 候选 %s 未出首帧，尝试下一个: %v", filepath.Base(path), verifyErr)
			c.stopExtension()
			lastErr = verifyErr
			continue
		}
		c.activeSOPath = path
		c.usedCachedRemote = false
		knownGoodServerSO.Store(c.device.deviceSn, filepath.Base(path))
		log.Printf("[H264Capture] 使用 %s 首帧验证成功，耗时 %v", filepath.Base(path), time.Since(t0))
		return &res, nil
	}

	knownGoodServerSO.Delete(c.device.deviceSn)
	if lastErr != nil {
		return nil, lastErr
	}
	return nil, fmt.Errorf("所有 HarmonyOS H.264 录屏扩展候选均启动失败")
}

func (c *H264Capture) Start(callback func(H264Frame)) error {
	if c.device == nil {
		return fmt.Errorf("device is nil")
	}

	tStart := time.Now()
	probe, err := ProbeHarmonyDevice(c.device.deviceSn)
	if err != nil {
		return err
	}
	if probe.UiTestVersion != "" {
		c.device.SetUiTestVersion(probe.UiTestVersion)
	}

	c.mu.Lock()
	c.probe = probe
	c.useUnixSocket = probe.UseUnixSocket
	c.mu.Unlock()

	res, err := c.startAndVerifyCandidates(probe)
	if err != nil {
		return err
	}

	c.mu.Lock()
	c.conn = res.grpcConn
	c.client = res.client
	c.streamCtx = res.ctx
	c.cancel = res.cancel
	c.localPort = res.port
	c.remoteAddr = res.remoteAddr
	c.callback = callback
	c.startedAt = time.Now()
	c.stopped = false
	c.lastSPS = nil
	c.lastPPS = nil
	c.framesReceived.Store(0)
	c.mu.Unlock()

	// 先将验证阶段收到的首帧入队，保证首帧零丢失
	if len(res.firstRaw) > 0 {
		c.processAnnexBPacket(res.firstRaw)
	}

	log.Printf("[H264Capture] HarmonyOS H.264 通道就绪: device=%s so=%s uitest=%s unix=%v scale=%d bitrate=%dMbps total=%v",
		c.device.deviceSn, filepath.Base(c.activeSOPath), probe.UiTestVersion, probe.UseUnixSocket, c.options.Scale, c.options.BitRate/(1024*1024), time.Since(tStart))

	go c.dispatchFrames()
	go c.readStreamLoop(res.stream)
	return nil
}

// RequestIDRFrame 触发设备端编码器立即输出关键帧（带最小间隔节流，避免风暴）。
func (c *H264Capture) RequestIDRFrame() {
	nowNs := time.Now().UnixNano()
	prevNs := c.lastIDRRequestNs.Load()
	if nowNs-prevNs < int64(300*time.Millisecond) {
		return
	}
	if !c.lastIDRRequestNs.CompareAndSwap(prevNs, nowNs) {
		return
	}

	c.mu.Lock()
	client := c.client
	stopped := c.stopped
	c.mu.Unlock()
	if stopped || client == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		defer cancel()
		_, _ = client.OnRequestIDRFrame(ctx, &scrcpyproto.Empty{})
	}()
}

// enqueueFrame 采用 GOP 感知队列策略：
// - Config 帧绝不丢失
// - 新 IDR 到达时若队列积压 >=4 帧，先清空旧非 Config 帧再入队，兼顾零花屏与低延迟
// - P 帧仅在队列满时进入 droppingUntilIDR 状态并请求 IDR，绝不丢弃单个 P 帧后继续送后续依赖帧
func (c *H264Capture) enqueueFrame(frame H264Frame) {
	c.mu.Lock()
	stopped := c.stopped
	c.mu.Unlock()
	if stopped {
		return
	}
	select {
	case <-c.dispatchStop:
		return
	default:
	}

	c.queueMu.Lock()
	defer c.queueMu.Unlock()

	if frame.IsConfig {
		select {
		case c.queue <- frame:
		default:
			c.drainStaleFramesLocked(true)
			select {
			case c.queue <- frame:
			default:
			}
		}
		return
	}

	if frame.IsKeyframe {
		c.droppingUntilIDR = false
		if len(c.queue) >= harmonyKeyframeDrainAt {
			c.drainStaleFramesLocked(true)
		}
		select {
		case c.queue <- frame:
		default:
			c.drainStaleFramesLocked(true)
			select {
			case c.queue <- frame:
			default:
			}
		}
		return
	}

	if c.droppingUntilIDR {
		return
	}

	select {
	case c.queue <- frame:
	default:
		c.droppingUntilIDR = true
		c.RequestIDRFrame()
	}
}

// drainStaleFramesLocked 排空队列中积压的旧帧；keepConfig=true 时保留所有尚未消费的 Config 帧。
func (c *H264Capture) drainStaleFramesLocked(keepConfig bool) {
	var preserved []H264Frame
	for {
		select {
		case old := <-c.queue:
			if keepConfig && old.IsConfig {
				preserved = append(preserved, old)
			}
		default:
			for _, cfg := range preserved {
				select {
				case c.queue <- cfg:
				default:
				}
			}
			return
		}
	}
}

func (c *H264Capture) dispatchFrames() {
	for {
		select {
		case <-c.dispatchStop:
			return
		case frame := <-c.queue:
			c.mu.Lock()
			callback := c.callback
			stopped := c.stopped
			c.mu.Unlock()
			if !stopped && callback != nil {
				callback(frame)
			}
		}
	}
}

func (c *H264Capture) notifyError(err error) {
	c.mu.Lock()
	stopped := c.stopped
	onError := c.onError
	c.mu.Unlock()
	if !stopped && onError != nil {
		onError(err)
	}
}

func (c *H264Capture) isDeviceOnline() bool {
	res, err := hdc.ExecuteHdcWithTimeout([]string{"list", "targets"}, 3*time.Second)
	if err != nil || res == nil || !res.Success {
		return false
	}
	return strings.Contains(res.Output, c.device.deviceSn)
}

func (c *H264Capture) readStreamLoop(stream scrcpyproto.ScrcpyService_OnStartClient) {
	for {
		reply, err := stream.Recv()
		if err != nil {
			c.mu.Lock()
			stopped := c.stopped
			c.mu.Unlock()
			if stopped {
				return
			}
			select {
			case <-c.dispatchStop:
				return
			default:
			}

			log.Printf("[H264Capture] gRPC 流中断，开始自动恢复: %v", err)
			newStream, recoverErr := c.recoverStream()
			if recoverErr != nil {
				log.Printf("[H264Capture] 自动恢复失败: %v", recoverErr)
				c.notifyError(fmt.Errorf("投屏连接中断: %v", recoverErr))
				return
			}
			stream = newStream
			continue
		}

		value, ok := reply.GetPayload()["data"]
		if !ok || value == nil || len(value.GetValBytes()) == 0 {
			continue
		}

		c.processAnnexBPacket(value.GetValBytes())
	}
}

func (c *H264Capture) processAnnexBPacket(raw []byte) {
	units := scrcpy.ParseAnnexBNALUnits(raw)
	if len(units) == 0 {
		return
	}

	var sps, pps []byte
	for _, nalu := range units {
		if len(nalu) == 0 {
			continue
		}
		switch nalu[0] & 0x1F {
		case 7:
			sps = nalu
		case 8:
			pps = nalu
		}
	}

	pts := time.Since(c.startedAt).Microseconds()

	// 检测 SPS/PPS 首次到达或变化（设备旋转、折叠屏展开/折叠时会产生新的 SPS/PPS）
	if sps != nil && pps != nil {
		c.mu.Lock()
		changed := !bytes.Equal(c.lastSPS, sps) || !bytes.Equal(c.lastPPS, pps)
		if changed {
			c.lastSPS = append([]byte(nil), sps...)
			c.lastPPS = append([]byte(nil), pps...)
		}
		c.mu.Unlock()

		if changed {
			record, err := scrcpy.BuildAVCDecoderConfigRecordFromSPSPPS(sps, pps)
			if err != nil {
				log.Printf("[H264Capture] 构建 AVCDecoderConfigRecord 失败: %v", err)
			} else {
				w, h, _ := scrcpy.ParseH264DimensionsFromSPS(sps)
				log.Printf("[H264Capture] H.264 配置更新: %dx%d (config=%dB)", w, h, len(record))
				c.enqueueFrame(H264Frame{
					Data:       record,
					IsConfig:   true,
					IsKeyframe: true,
					Width:      int(w),
					Height:     int(h),
					PTS:        pts,
				})
			}
		}
	}

	avccData, isKeyframe, hasVCL := scrcpy.BuildAVCCFromNALUnits(units)
	if !hasVCL {
		return
	}

	c.framesReceived.Add(1)
	c.enqueueFrame(H264Frame{
		Data:       avccData,
		IsConfig:   false,
		IsKeyframe: isKeyframe,
		PTS:        pts,
	})
}

func (c *H264Capture) recoverStream() (scrcpyproto.ScrcpyService_OnStartClient, error) {
	// 阶段 1：轻量级 gRPC 重连（扩展进程仍存活，仅流断开）
	for attempt := 1; attempt <= 2; attempt++ {
		select {
		case <-c.dispatchStop:
			return nil, fmt.Errorf("stopped")
		case <-time.After(time.Duration(attempt) * 200 * time.Millisecond):
		}

		c.mu.Lock()
		stopped := c.stopped
		client := c.client
		streamCtx := c.streamCtx
		c.mu.Unlock()
		if stopped || client == nil || streamCtx == nil {
			return nil, fmt.Errorf("stopped")
		}

		newStream, err := client.OnStart(streamCtx, &scrcpyproto.Empty{})
		if err == nil {
			c.mu.Lock()
			c.lastSPS = nil
			c.lastPPS = nil
			c.mu.Unlock()
			c.RequestIDRFrame()
			log.Printf("[H264Capture] gRPC 轻量重连成功 (attempt %d)", attempt)
			return newStream, nil
		}
		log.Printf("[H264Capture] gRPC 轻量重连失败 (%d/2): %v", attempt, err)
	}

	// 阶段 2：检查设备是否仍在线；若在线则重启设备端扩展并重建端口转发与 gRPC 连接
	if !c.isDeviceOnline() {
		return nil, fmt.Errorf("设备已离线")
	}

	c.mu.Lock()
	if c.stopped {
		c.mu.Unlock()
		return nil, fmt.Errorf("stopped")
	}
	oldCancel := c.cancel
	oldConn := c.conn
	oldPort := c.localPort
	oldRemote := c.remoteAddr
	useUnix := c.useUnixSocket
	c.mu.Unlock()

	if oldCancel != nil {
		oldCancel()
	}
	if oldConn != nil {
		_ = oldConn.Close()
	}
	if oldPort != 0 {
		_ = c.device.removeForward(fmt.Sprintf("tcp:%d", oldPort), oldRemote)
	}

	var (
		res *verifiedStreamResult
		err error
	)
	if startErr := c.startExtensionInShell(nil, useUnix, false); startErr == nil {
		var verified verifiedStreamResult
		verified.grpcConn, verified.client, verified.stream, verified.ctx, verified.cancel, verified.port, verified.remoteAddr, verified.firstRaw, err = c.connectAndVerifyFirstFrame(useUnix, 2500*time.Millisecond)
		if err == nil {
			res = &verified
		}
	}
	if res == nil {
		probe, probeErr := ProbeHarmonyDevice(c.device.deviceSn)
		if probeErr != nil {
			return nil, fmt.Errorf("重启录屏扩展失败: %w", probeErr)
		}
		res, err = c.startAndVerifyCandidates(probe)
		if err != nil {
			return nil, fmt.Errorf("重新部署录屏扩展失败: %w", err)
		}
		useUnix = probe.UseUnixSocket
	}

	c.mu.Lock()
	if c.stopped {
		c.mu.Unlock()
		res.cancel()
		_ = res.grpcConn.Close()
		_ = c.device.removeForward(fmt.Sprintf("tcp:%d", res.port), res.remoteAddr)
		c.stopExtension()
		return nil, fmt.Errorf("stopped")
	}
	c.conn = res.grpcConn
	c.client = res.client
	c.streamCtx = res.ctx
	c.cancel = res.cancel
	c.localPort = res.port
	c.remoteAddr = res.remoteAddr
	c.useUnixSocket = useUnix
	c.lastSPS = nil
	c.lastPPS = nil
	c.mu.Unlock()

	if len(res.firstRaw) > 0 {
		c.processAnnexBPacket(res.firstRaw)
	}
	log.Printf("[H264Capture] 设备端扩展重建成功，恢复推流")
	return res.stream, nil
}

func (c *H264Capture) Stop() error {
	c.mu.Lock()
	if c.stopped {
		c.mu.Unlock()
		return nil
	}
	c.stopped = true
	cancel := c.cancel
	conn := c.conn
	localPort := c.localPort
	remoteAddr := c.remoteAddr
	client := c.client
	c.mu.Unlock()

	select {
	case <-c.dispatchStop:
	default:
		close(c.dispatchStop)
	}
	if client != nil {
		ctx, cancelEnd := context.WithTimeout(context.Background(), 1*time.Second)
		_, _ = client.OnEnd(ctx, &scrcpyproto.Empty{})
		cancelEnd()
	}
	if cancel != nil {
		cancel()
	}
	if conn != nil {
		_ = conn.Close()
	}
	if localPort != 0 {
		_ = c.device.removeForward(fmt.Sprintf("tcp:%d", localPort), remoteAddr)
	}
	c.stopExtension()
	// 保留 /data/local/tmp/libscreen_casting.z.so 以命中下次启动的 MD5 缓存（与 DevEco Testing 一致）
	return nil
}
