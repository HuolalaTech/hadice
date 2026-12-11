package arkhook

import (
	"bufio"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"Hadice/backend/hdc"
	"Hadice/backend/hiprofiler"
)

const (
	// deviceHookPort 是目标 APP 内 Hook 脚本连接的设备端本地端口，通过 hdc rport 映射到 PC 空闲端口。
	deviceHookPort = 35202
)

// CaptureConfig ArkHook 抓包配置
type CaptureConfig struct {
	DeviceID      string
	PID           int
	BundleName    string
	ProcessName   string
	WaitForLaunch bool
	EmitEvent     func(eventName string, data interface{})
}

// ArkHookCaptureSession 表示一个运行中的 ArkHook 抓包会话
type ArkHookCaptureSession struct {
	DeviceID      string
	PID           int
	BundleName    string
	ProcessName   string
	WaitForLaunch bool
	emitEvent     func(eventName string, data interface{})

	localPort int
	listener  net.Listener
	stopCh    chan struct{}
	stopOnce  sync.Once

	mu         sync.RWMutex
	writeMu    sync.Mutex
	isRunning  bool
	stopReason string
	conns      map[net.Conn]struct{}
}

// ArkHookRestartWatcher 在目标进程退出后等待新 PID 并自动重新注入
type ArkHookRestartWatcher struct {
	DeviceID      string
	OldPID        int
	BundleName    string
	ProcessName   string
	WaitForLaunch bool
	emitEvent     func(eventName string, data interface{})
	stopCh        chan struct{}
	stopOnce      sync.Once
}

var (
	captureSessions     = make(map[string]*ArkHookCaptureSession) // key: deviceID:pid
	restartWatchers     = make(map[string]*ArkHookRestartWatcher) // key: deviceID:processName
	mockConfigs         = make(map[string]json.RawMessage)        // key: deviceID
	appDebugWaitDevices = make(map[string]string)                 // key: deviceID -> bundleName
	sessionsMutex       sync.RWMutex
	startMutex          sync.Mutex
)

// PushMockConfig 缓存并推送 Mock 配置到指定设备当前活跃的 ArkHook 会话。
// 即使当前尚未开始抓包，也会缓存下来，待 Hook 注入完成（hook_ready）时自动下发。
func PushMockConfig(deviceID string, configJSON string) error {
	if deviceID == "" {
		return fmt.Errorf("deviceID 不能为空")
	}
	trimmed := strings.TrimSpace(configJSON)
	if trimmed == "" {
		trimmed = `{"enabled":false,"rules":[]}`
	}
	if !json.Valid([]byte(trimmed)) {
		return fmt.Errorf("无效的 Mock 配置 JSON")
	}
	raw := json.RawMessage(trimmed)

	sessionsMutex.Lock()
	mockConfigs[deviceID] = raw
	var active []*ArkHookCaptureSession
	for _, s := range captureSessions {
		if s.DeviceID == deviceID && s.running() {
			active = append(active, s)
		}
	}
	sessionsMutex.Unlock()

	var firstErr error
	totalConns := 0
	for _, s := range active {
		n, err := s.broadcastMockConfig(raw)
		totalConns += n
		if err != nil && firstErr == nil {
			firstErr = err
		}
	}
	log.Printf("[ArkHook] PushMockConfig: device=%s, activeSessions=%d, conns=%d, bytes=%d, err=%v",
		deviceID, len(active), totalConns, len(raw), firstErr)
	return firstErr
}

func getCachedMockConfig(deviceID string) json.RawMessage {
	sessionsMutex.RLock()
	defer sessionsMutex.RUnlock()
	return mockConfigs[deviceID]
}

// StartCapture 启动 ArkHook 抓包
func StartCapture(config CaptureConfig) error {
	return startCapture(config, true, false, nil)
}

func startCapture(config CaptureConfig, cleanExisting bool, fromWaitForLaunch bool, cancelCh <-chan struct{}) error {
	startMutex.Lock()
	defer startMutex.Unlock()

	if cancelCh != nil {
		select {
		case <-cancelCh:
			return fmt.Errorf("已停止等待进程重启")
		default:
		}
	}

	if cleanExisting {
		StopAllCaptures(config.DeviceID)
	}

	if config.WaitForLaunch && cleanExisting {
		if err := enableAppDebugWait(config.DeviceID, config.BundleName); err != nil {
			emitCaptureState(config.EmitEvent, config.DeviceID, config.PID, config.BundleName, config.ProcessName, "error", err.Error(), 0)
			return err
		}
		sessionsMutex.Lock()
		appDebugWaitDevices[config.DeviceID] = config.BundleName
		sessionsMutex.Unlock()
	}

	// 冷启动等待模式：进程尚未启动时，直接进入 waiting 状态等待新 PID 出现并注入
	if config.PID <= 0 && config.WaitForLaunch {
		emitCaptureState(config.EmitEvent, config.DeviceID, 0, config.BundleName, config.ProcessName, "waiting", "waitingForLaunch", 0)
		startRestartWatcherFromConfig(config)
		log.Printf("[ArkHook] 已进入启动等待 Hook 模式: device=%s, bundle=%s, process=%s",
			config.DeviceID, config.BundleName, config.ProcessName)
		return nil
	}

	key := sessionKey(config.DeviceID, config.PID)

	sessionsMutex.RLock()
	if _, exists := captureSessions[key]; exists {
		sessionsMutex.RUnlock()
		return fmt.Errorf("该进程已在 ArkHook 抓包中: PID=%d", config.PID)
	}
	sessionsMutex.RUnlock()

	emitCaptureState(config.EmitEvent, config.DeviceID, config.PID, config.BundleName, config.ProcessName, "starting", "", 0)
	removeArkHookReverseForwards(config.DeviceID)

	// 1. 启动本地 TCP Server（随机空闲端口）接收 Hook 上报的 NDJSON 流
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		if config.WaitForLaunch && cleanExisting {
			clearAppDebugWaitForDevice(config.DeviceID)
		}
		emitCaptureState(config.EmitEvent, config.DeviceID, config.PID, config.BundleName, config.ProcessName, "error", err.Error(), 0)
		return fmt.Errorf("启动本地 TCP 接收服务失败: %w", err)
	}
	localPort := listener.Addr().(*net.TCPAddr).Port

	// 2. 建立反向端口转发：设备 127.0.0.1:35202 -> PC 127.0.0.1:<localPort>
	if err := setupReversePortForward(config.DeviceID, localPort); err != nil {
		listener.Close()
		if config.WaitForLaunch && cleanExisting {
			clearAppDebugWaitForDevice(config.DeviceID)
		}
		emitCaptureState(config.EmitEvent, config.DeviceID, config.PID, config.BundleName, config.ProcessName, "error", err.Error(), 0)
		return fmt.Errorf("建立 hdc rport 失败: %w", err)
	}

	session := &ArkHookCaptureSession{
		DeviceID:      config.DeviceID,
		PID:           config.PID,
		BundleName:    config.BundleName,
		ProcessName:   config.ProcessName,
		WaitForLaunch: config.WaitForLaunch,
		emitEvent:     config.EmitEvent,
		localPort:     localPort,
		listener:      listener,
		stopCh:        make(chan struct{}),
		isRunning:     true,
		conns:         make(map[net.Conn]struct{}),
	}

	// 先启动 TCP 接收循环，这样 Hook 注入完成发出 hook_ready 时能立即连上
	go session.acceptLoop()

	// 3. 注入 install.abc 到目标进程
	var injectErr error
	if fromWaitForLaunch {
		injectErr = InstallHookWaitingForDebugger(config.DeviceID, config.BundleName, config.PID)
	} else {
		injectErr = InstallHook(config.DeviceID, config.BundleName, config.PID)
	}
	if injectErr != nil {
		session.markStopped("injectError")
		close(session.stopCh)
		listener.Close()
		removeReversePortForward(config.DeviceID, localPort)
		if config.WaitForLaunch && cleanExisting {
			clearAppDebugWaitForDevice(config.DeviceID)
		}
		emitCaptureState(config.EmitEvent, config.DeviceID, config.PID, config.BundleName, config.ProcessName, "error", injectErr.Error(), 0)
		return fmt.Errorf("注入 ArkHook 字节码失败: %w", injectErr)
	}

	sessionsMutex.Lock()
	if _, exists := captureSessions[key]; exists {
		sessionsMutex.Unlock()
		session.stop("replaced")
		return fmt.Errorf("该进程已在 ArkHook 抓包中: PID=%d", config.PID)
	}
	captureSessions[key] = session
	sessionsMutex.Unlock()

	go session.monitorProcess()
	session.emitState("capturing", "")

	log.Printf("[ArkHook] 抓包已启动: device=%s, bundle=%s, pid=%d, localPort=%d",
		config.DeviceID, config.BundleName, config.PID, localPort)
	return nil
}

// StopCapture 停止指定进程的 ArkHook 抓包
func StopCapture(deviceID string, pid int) error {
	key := sessionKey(deviceID, pid)

	sessionsMutex.RLock()
	session, exists := captureSessions[key]
	var watcher *ArkHookRestartWatcher
	if !exists {
		for _, candidate := range restartWatchers {
			if candidate.DeviceID == deviceID && (pid <= 0 || candidate.OldPID == pid) {
				watcher = candidate
				break
			}
		}
	}
	sessionsMutex.RUnlock()

	if !exists {
		if watcher != nil {
			watcher.stop()
		}
		return nil
	}

	session.stop("manual")
	return nil
}

// StopAllCaptures 停止指定设备的全部 ArkHook 会话；deviceID 为空时停止全部设备。
func StopAllCaptures(deviceID string) int {
	sessionsMutex.RLock()
	sessions := make([]*ArkHookCaptureSession, 0)
	watchers := make([]*ArkHookRestartWatcher, 0)
	deviceIDs := make(map[string]struct{})
	for _, s := range captureSessions {
		if deviceID == "" || s.DeviceID == deviceID {
			sessions = append(sessions, s)
			deviceIDs[s.DeviceID] = struct{}{}
		}
	}
	for _, w := range restartWatchers {
		if deviceID == "" || w.DeviceID == deviceID {
			watchers = append(watchers, w)
			deviceIDs[w.DeviceID] = struct{}{}
		}
	}
	sessionsMutex.RUnlock()

	for _, w := range watchers {
		w.stop()
	}
	for _, s := range sessions {
		s.stop("manual")
	}
	if deviceID != "" {
		deviceIDs[deviceID] = struct{}{}
	}
	for id := range deviceIDs {
		removeArkHookReverseForwards(id)
		clearAppDebugWaitForDevice(id)
	}
	return len(sessions) + len(watchers)
}

// GetCaptureStatus 获取指定设备当前的 ArkHook 抓包状态。
func GetCaptureStatus(deviceID string) map[string]interface{} {
	sessionsMutex.RLock()
	defer sessionsMutex.RUnlock()

	for _, session := range captureSessions {
		if session.DeviceID != deviceID {
			continue
		}
		running := session.running()
		state := "idle"
		if running {
			state = "capturing"
		}
		return map[string]interface{}{
			"state":       state,
			"isCapturing": running,
			"pid":         session.PID,
			"bundleName":  session.BundleName,
			"processName": session.ProcessName,
			"localPort":   session.localPort,
		}
	}
	for _, watcher := range restartWatchers {
		if watcher.DeviceID != deviceID {
			continue
		}
		return map[string]interface{}{
			"state":       "waiting",
			"isCapturing": false,
			"pid":         0,
			"bundleName":  watcher.BundleName,
			"processName": watcher.ProcessName,
			"reason":      "processExited",
		}
	}
	return map[string]interface{}{
		"state":       "idle",
		"isCapturing": false,
	}
}

func (s *ArkHookCaptureSession) acceptLoop() {
	for {
		conn, err := s.listener.Accept()
		if err != nil {
			select {
			case <-s.stopCh:
				return
			default:
				if !s.running() {
					return
				}
				log.Printf("[ArkHook] Accept 错误: %v", err)
				return
			}
		}

		s.mu.Lock()
		s.conns[conn] = struct{}{}
		s.mu.Unlock()

		go s.handleConn(conn)
	}
}

type hookEventPayload struct {
	Type            string            `json:"type"`
	Source          string            `json:"source"`
	ID              string            `json:"id"`
	Timestamp       int64             `json:"timestamp"`
	Duration        int64             `json:"duration"`
	Method          string            `json:"method"`
	URL             string            `json:"url"`
	StatusCode      int               `json:"statusCode"`
	RequestHeaders  map[string]string `json:"requestHeaders"`
	ResponseHeaders map[string]string `json:"responseHeaders"`
	RequestBody     string            `json:"requestBody"`
	ResponseBody    string            `json:"responseBody"`
	Error           string            `json:"error"`
	Mocked          bool              `json:"mocked"`
	MockRuleID      string            `json:"mockRuleId"`
	MockRuleName    string            `json:"mockRuleName"`
	Hooks           int               `json:"hooks"`
	Enabled         bool              `json:"enabled"`
	RulesCount      int               `json:"rulesCount"`
}

func encodeMockConfigPacket(raw json.RawMessage) ([]byte, error) {
	packet := map[string]interface{}{
		"type": "mock_config_update",
		"data": raw,
	}
	b, err := json.Marshal(packet)
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}

func (s *ArkHookCaptureSession) sendMockConfigToConn(conn net.Conn, raw json.RawMessage) error {
	if len(raw) == 0 || conn == nil {
		return nil
	}
	frame, err := encodeMockConfigPacket(raw)
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_ = conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
	_, err = conn.Write(frame)
	_ = conn.SetWriteDeadline(time.Time{})
	return err
}

func (s *ArkHookCaptureSession) broadcastMockConfig(raw json.RawMessage) (int, error) {
	s.mu.RLock()
	conns := make([]net.Conn, 0, len(s.conns))
	for c := range s.conns {
		conns = append(conns, c)
	}
	s.mu.RUnlock()

	var firstErr error
	for _, c := range conns {
		if err := s.sendMockConfigToConn(c, raw); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return len(conns), firstErr
}

func (s *ArkHookCaptureSession) handleConn(conn net.Conn) {
	defer func() {
		conn.Close()
		s.mu.Lock()
		delete(s.conns, conn)
		s.mu.Unlock()
	}()

	scanner := bufio.NewScanner(conn)
	// 支持单条最大 8 MiB 的大 JSON 请求/响应体
	scanner.Buffer(make([]byte, 64*1024), 8*1024*1024)

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var ev hookEventPayload
		if err := json.Unmarshal([]byte(line), &ev); err != nil {
			log.Printf("[ArkHook] 解析 NDJSON 失败: %v", err)
			continue
		}
		switch ev.Type {
		case "hook_ready":
			log.Printf("[ArkHook] Hook 已就绪并连上 TCP: device=%s, pid=%d, hooks=%d", s.DeviceID, s.PID, ev.Hooks)
			if cached := getCachedMockConfig(s.DeviceID); len(cached) > 0 {
				if err := s.sendMockConfigToConn(conn, cached); err != nil {
					log.Printf("[ArkHook] 自动下发缓存 Mock 配置失败: device=%s, err=%v", s.DeviceID, err)
				} else {
					log.Printf("[ArkHook] 已自动下发缓存 Mock 配置: device=%s", s.DeviceID)
				}
			}
		case "mock_config_ack":
			log.Printf("[ArkHook] APP 已确认 Mock 配置: device=%s, pid=%d, enabled=%v, rules=%d",
				s.DeviceID, s.PID, ev.Enabled, ev.RulesCount)
		case "http_event":
			if ev.URL == "" {
				continue
			}
			reqMap := convertHookEventToNetworkRequest(&ev)
			if s.emitEvent != nil {
				s.emitEvent("networkCapture:requestReceived", map[string]interface{}{
					"deviceId": s.DeviceID,
					"request":  reqMap,
				})
			}
		}
	}
}

func convertHookEventToNetworkRequest(ev *hookEventPayload) map[string]interface{} {
	ts := ev.Timestamp
	if ts <= 0 {
		ts = time.Now().UnixMilli()
	}
	id := ev.ID
	if id == "" {
		id = fmt.Sprintf("arkhook-%d-%s", time.Now().UnixNano(), truncateString(ev.URL, 40))
	}
	method := strings.ToUpper(strings.TrimSpace(ev.Method))
	if method == "" {
		method = "GET"
	}

	req := map[string]interface{}{
		"id":              id,
		"timestamp":       ts,
		"method":          method,
		"url":             truncateString(ev.URL, 200),
		"fullUrl":         ev.URL,
		"statusCode":      ev.StatusCode,
		"requestHeaders":  ev.RequestHeaders,
		"responseHeaders": ev.ResponseHeaders,
		"requestBody":     ev.RequestBody,
		"responseBody":    ev.ResponseBody,
		"direction":       "response",
	}
	if ev.Duration > 0 {
		req["duration"] = ev.Duration
	}
	if ev.Error != "" {
		req["error"] = ev.Error
	}
	if ev.Mocked {
		extra := map[string]interface{}{
			"mocked": true,
		}
		if ev.MockRuleID != "" {
			extra["mockRuleId"] = ev.MockRuleID
		}
		if ev.MockRuleName != "" {
			extra["mockRuleName"] = ev.MockRuleName
		}
		req["extra"] = extra
	}
	return req
}

func (s *ArkHookCaptureSession) monitorProcess() {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-s.stopCh:
			return
		case <-ticker.C:
			if !s.running() {
				return
			}
			pid, found, err := hiprofiler.QueryPidByProcessName(s.DeviceID, s.ProcessName)
			if err != nil {
				continue
			}
			if !found || pid != s.PID {
				log.Printf("[ArkHook] 检测到目标进程退出或重启: ProcessName=%s, oldPID=%d, curPID=%d", s.ProcessName, s.PID, pid)
				s.stop("processExited")
				return
			}
		}
	}
}

func (s *ArkHookCaptureSession) stop(reason string) {
	s.stopOnce.Do(func() {
		s.markStopped(reason)
		if reason == "manual" {
			s.emitState("stopping", reason)
		}

		// 手动停止或替换时尝试卸载目标进程里的 Hook（进程已退出则跳过）
		if reason == "manual" || reason == "replaced" {
			if err := UninstallHook(s.DeviceID, s.BundleName, s.PID); err != nil {
				log.Printf("[ArkHook] 卸载 Hook 失败（进程可能已退出）: device=%s, pid=%d, err=%v", s.DeviceID, s.PID, err)
			}
		}

		close(s.stopCh)
		if s.listener != nil {
			_ = s.listener.Close()
		}
		s.mu.Lock()
		for c := range s.conns {
			_ = c.Close()
		}
		s.conns = make(map[net.Conn]struct{})
		s.mu.Unlock()

		removeReversePortForward(s.DeviceID, s.localPort)

		key := sessionKey(s.DeviceID, s.PID)
		sessionsMutex.Lock()
		if current, exists := captureSessions[key]; exists && current == s {
			delete(captureSessions, key)
		}
		sessionsMutex.Unlock()

		if reason == "processExited" {
			s.emitState("waiting", "processExited")
			startRestartWatcher(s)
		} else {
			if s.WaitForLaunch && reason == "manual" {
				clearAppDebugWaitForDevice(s.DeviceID)
			}
			s.emitState("idle", reason)
		}
		log.Printf("[ArkHook] 抓包已停止: device=%s, pid=%d, reason=%s", s.DeviceID, s.PID, reason)
	})
}

func startRestartWatcher(session *ArkHookCaptureSession) {
	startRestartWatcherFromConfig(CaptureConfig{
		DeviceID:      session.DeviceID,
		PID:           session.PID,
		BundleName:    session.BundleName,
		ProcessName:   session.ProcessName,
		WaitForLaunch: session.WaitForLaunch,
		EmitEvent:     session.emitEvent,
	})
}

func startRestartWatcherFromConfig(config CaptureConfig) {
	key := restartWatcherKey(config.DeviceID, config.ProcessName)
	watcher := &ArkHookRestartWatcher{
		DeviceID:      config.DeviceID,
		OldPID:        config.PID,
		BundleName:    config.BundleName,
		ProcessName:   config.ProcessName,
		WaitForLaunch: config.WaitForLaunch,
		emitEvent:     config.EmitEvent,
		stopCh:        make(chan struct{}),
	}

	sessionsMutex.Lock()
	if _, exists := restartWatchers[key]; exists {
		sessionsMutex.Unlock()
		return
	}
	restartWatchers[key] = watcher
	sessionsMutex.Unlock()

	go watcher.run()
}

func (w *ArkHookRestartWatcher) stop() {
	w.stopOnce.Do(func() {
		close(w.stopCh)
		key := restartWatcherKey(w.DeviceID, w.ProcessName)
		sessionsMutex.Lock()
		if current, exists := restartWatchers[key]; exists && current == w {
			delete(restartWatchers, key)
		}
		sessionsMutex.Unlock()
		if w.WaitForLaunch {
			clearAppDebugWaitForDevice(w.DeviceID)
		}
		emitCaptureState(w.emitEvent, w.DeviceID, 0, w.BundleName, w.ProcessName, "idle", "manual", 0)
	})
}

func (w *ArkHookRestartWatcher) run() {
	pollInterval := 500 * time.Millisecond
	if w.WaitForLaunch {
		pollInterval = 200 * time.Millisecond
	}
	timer := time.NewTimer(pollInterval)
	defer timer.Stop()

	for {
		select {
		case <-w.stopCh:
			return
		case <-timer.C:
		}

		pid, found, err := hiprofiler.QueryPidByProcessName(w.DeviceID, w.ProcessName)
		if err != nil {
			timer.Reset(1 * time.Second)
			continue
		}
		if !found || pid <= 0 {
			timer.Reset(pollInterval)
			continue
		}

		// 非等待启动模式下，等待新进程 ArkTS 运行时初始化片刻再注入；
		// 等待启动模式下进程已被 aa appdebug 挂起，直接连接注入即可。
		if !w.WaitForLaunch {
			select {
			case <-w.stopCh:
				return
			case <-time.After(1 * time.Second):
			}
		}

		emitCaptureState(w.emitEvent, w.DeviceID, pid, w.BundleName, w.ProcessName, "restarting", "newPidDetected", 0)
		err = startCapture(CaptureConfig{
			DeviceID:      w.DeviceID,
			PID:           pid,
			BundleName:    w.BundleName,
			ProcessName:   w.ProcessName,
			WaitForLaunch: w.WaitForLaunch,
			EmitEvent:     w.emitEvent,
		}, false, w.WaitForLaunch, w.stopCh)
		if err != nil {
			log.Printf("[ArkHook] 新 PID 自动恢复失败: ProcessName=%s, PID=%d, err=%v", w.ProcessName, pid, err)
			select {
			case <-w.stopCh:
				return
			default:
			}
			emitCaptureState(w.emitEvent, w.DeviceID, 0, w.BundleName, w.ProcessName, "waiting", err.Error(), 0)
			select {
			case <-w.stopCh:
				return
			case <-time.After(2 * time.Second):
			}
			timer.Reset(pollInterval)
			continue
		}

		select {
		case <-w.stopCh:
			_ = StopCapture(w.DeviceID, pid)
			return
		default:
		}

		key := restartWatcherKey(w.DeviceID, w.ProcessName)
		sessionsMutex.Lock()
		if current, exists := restartWatchers[key]; exists && current == w {
			delete(restartWatchers, key)
		}
		sessionsMutex.Unlock()
		log.Printf("[ArkHook] 已自动恢复到新 PID: ProcessName=%s, %d -> %d", w.ProcessName, w.OldPID, pid)
		return
	}
}

func (s *ArkHookCaptureSession) running() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.isRunning
}

func (s *ArkHookCaptureSession) markStopped(reason string) {
	s.mu.Lock()
	s.isRunning = false
	s.stopReason = reason
	s.mu.Unlock()
}

func (s *ArkHookCaptureSession) emitState(state string, reason string) {
	emitCaptureState(s.emitEvent, s.DeviceID, s.PID, s.BundleName, s.ProcessName, state, reason, s.localPort)
}

func emitCaptureState(
	emitEvent func(eventName string, data interface{}),
	deviceID string,
	pid int,
	bundleName string,
	processName string,
	state string,
	reason string,
	localPort int,
) {
	if emitEvent == nil {
		return
	}
	emitEvent("arkhook:captureStateChanged", map[string]interface{}{
		"deviceId":    deviceID,
		"pid":         pid,
		"bundleName":  bundleName,
		"processName": processName,
		"state":       state,
		"isCapturing": state == "capturing",
		"localPort":   localPort,
		"reason":      reason,
	})
}

func setupReversePortForward(deviceID string, localPort int) error {
	args := []string{"-t", deviceID, "rport", fmt.Sprintf("tcp:%d", deviceHookPort), fmt.Sprintf("tcp:%d", localPort)}
	result, err := hdc.ExecuteHdcWithTimeout(args, 10*time.Second)
	if err != nil {
		return fmt.Errorf("hdc rport 失败: %w", err)
	}
	if !strings.Contains(result.Output, "OK") && !strings.Contains(result.Output, "Forwardport result:OK") {
		return fmt.Errorf("hdc rport 失败: %s", strings.TrimSpace(result.Output))
	}
	return nil
}

func removeReversePortForward(deviceID string, localPort int) {
	if localPort <= 0 {
		return
	}
	args := []string{"-t", deviceID, "fport", "rm", fmt.Sprintf("tcp:%d", deviceHookPort), fmt.Sprintf("tcp:%d", localPort)}
	if _, err := hdc.ExecuteHdcWithTimeout(args, 5*time.Second); err != nil {
		log.Printf("[ArkHook] 清理 rport 失败: device=%s, localPort=%d, err=%v", deviceID, localPort, err)
	}
}

func removeArkHookReverseForwards(deviceID string) {
	result, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "fport", "ls"}, 5*time.Second)
	if err != nil || !result.Success {
		return
	}
	deviceSpec := fmt.Sprintf("tcp:%d", deviceHookPort)
	for _, line := range strings.Split(result.Output, "\n") {
		if !strings.Contains(line, "[Reverse]") || !strings.Contains(line, deviceSpec) {
			continue
		}
		fields := strings.Fields(line)
		for i := 0; i < len(fields)-1; i++ {
			if fields[i] == deviceSpec && strings.HasPrefix(fields[i+1], "tcp:") {
				localPort, parseErr := strconv.Atoi(strings.TrimPrefix(fields[i+1], "tcp:"))
				if parseErr == nil && localPort > 0 {
					removeReversePortForward(deviceID, localPort)
				}
				break
			}
		}
	}
}

func getFreePort() (int, error) {
	addr, err := net.ResolveTCPAddr("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	l, err := net.ListenTCP("tcp", addr)
	if err != nil {
		return 0, err
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port, nil
}

func sessionKey(deviceID string, pid int) string {
	return fmt.Sprintf("%s:%d", deviceID, pid)
}

func restartWatcherKey(deviceID string, processName string) string {
	return fmt.Sprintf("%s:%s", deviceID, processName)
}

func truncateString(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen]
}

func enableAppDebugWait(deviceID, bundleName string) error {
	if deviceID == "" || bundleName == "" {
		return fmt.Errorf("开启启动等待 Hook 需要有效的 deviceID 和 bundleName")
	}
	res, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "aa", "appdebug", "-b", bundleName, "-p"}, 8*time.Second)
	if err != nil {
		return fmt.Errorf("设置 aa appdebug 失败: %w", err)
	}
	if !res.Success && !strings.Contains(res.Output, "successfully") {
		return fmt.Errorf("设置 aa appdebug 失败: %s %s", strings.TrimSpace(res.Output), strings.TrimSpace(res.Error))
	}
	log.Printf("[ArkHook] 已开启启动等待 Hook (aa appdebug -b %s -p): device=%s", bundleName, deviceID)
	return nil
}

func clearAppDebugWaitForDevice(deviceID string) {
	if deviceID == "" {
		return
	}
	sessionsMutex.Lock()
	bundleName, exists := appDebugWaitDevices[deviceID]
	if exists {
		delete(appDebugWaitDevices, deviceID)
	}
	sessionsMutex.Unlock()
	if !exists {
		return
	}
	if _, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "aa", "appdebug", "-c"}, 5*time.Second); err != nil {
		log.Printf("[ArkHook] 取消 aa appdebug 失败: device=%s, bundle=%s, err=%v", deviceID, bundleName, err)
	} else {
		log.Printf("[ArkHook] 已取消启动等待 Hook (aa appdebug -c): device=%s, bundle=%s", deviceID, bundleName)
	}
}
