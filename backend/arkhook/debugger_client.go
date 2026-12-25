package arkhook

import (
	"bufio"
	"crypto/rand"
	_ "embed"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"strings"
	"time"

	"Hadice/backend/hdc"
)

//go:embed hook/install.abc
var installABC []byte

//go:embed hook/uninstall.abc
var uninstallABC []byte

// InstallHook 向目标运行中进程注入 ArkHook 安装字节码。
func InstallHook(deviceID, bundleName string, pid int) error {
	return InjectABCWithOptions(deviceID, bundleName, pid, installABC, false)
}

// InstallHookWaitingForDebugger 向处于 aa appdebug 等待调试状态的新启动进程注入 ArkHook 安装字节码。
func InstallHookWaitingForDebugger(deviceID, bundleName string, pid int) error {
	return InjectABCWithOptions(deviceID, bundleName, pid, installABC, true)
}

// UninstallHook 向目标运行中进程注入 ArkHook 卸载字节码，恢复原始方法。
func UninstallHook(deviceID, bundleName string, pid int) error {
	return InjectABCWithOptions(deviceID, bundleName, pid, uninstallABC, false)
}

// InjectABC 通过 ArkCompiler Debugger 通道向运行中 Debug 进程短暂注入并执行 .abc 字节码。
// 无论执行成功与否，都会保证发送 Debugger.resume、清理端口转发并执行 aa detach。
func InjectABC(deviceID, bundleName string, pid int, abcBytes []byte) error {
	return InjectABCWithOptions(deviceID, bundleName, pid, abcBytes, false)
}

// InjectABCWithOptions 支持普通运行中注入（waitForDebugger=false）和启动等待调试注入（waitForDebugger=true）。
func InjectABCWithOptions(deviceID, bundleName string, pid int, abcBytes []byte, waitForDebugger bool) error {
	if deviceID == "" || bundleName == "" || pid <= 0 {
		return fmt.Errorf("无效的注入参数: device=%s, bundle=%s, pid=%d", deviceID, bundleName, pid)
	}
	if len(abcBytes) == 0 {
		return fmt.Errorf("注入字节码为空")
	}

	// 1. 普通模式下让目标进程进入 debug attach 状态；waitForDebugger 模式下进程已由 aa appdebug 挂起等待调试器连接。
	if !waitForDebugger {
		attachRes, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "aa", "attach", "-b", bundleName}, 8*time.Second)
		if err != nil {
			return fmt.Errorf("aa attach 失败: %w", err)
		}
		if !attachRes.Success && !strings.Contains(attachRes.Output, "successfully") {
			return fmt.Errorf("aa attach 失败: %s %s", strings.TrimSpace(attachRes.Output), strings.TrimSpace(attachRes.Error))
		}
	}
	// 无论普通模式还是 waitForDebugger 模式，注入并关闭调试会话后都执行 aa detach 尽快释放调试状态（不影响 aa appdebug -p 持久化标记）。
	defer func() {
		if _, derr := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "shell", "aa", "detach", "-b", bundleName}, 5*time.Second); derr != nil {
			log.Printf("[ArkHook] aa detach 失败: device=%s, bundle=%s, err=%v", deviceID, bundleName, derr)
		}
	}()

	// 2. 建立临时 ark:<pid>@<pid>@Debugger 端口转发
	localPort, err := getFreePort()
	if err != nil {
		return fmt.Errorf("获取本地空闲端口失败: %w", err)
	}
	remoteSpec := fmt.Sprintf("ark:%d@%d@Debugger", pid, pid)
	localSpec := fmt.Sprintf("tcp:%d", localPort)
	fportRes, err := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "fport", localSpec, remoteSpec}, 8*time.Second)
	if err != nil {
		return fmt.Errorf("hdc fport %s 失败: %w", remoteSpec, err)
	}
	if !strings.Contains(fportRes.Output, "OK") && !strings.Contains(fportRes.Output, "Forwardport result:OK") {
		return fmt.Errorf("hdc fport %s 失败: %s", remoteSpec, strings.TrimSpace(fportRes.Output))
	}
	defer func() {
		if _, rerr := hdc.ExecuteHdcWithTimeout([]string{"-t", deviceID, "fport", "rm", localSpec, remoteSpec}, 5*time.Second); rerr != nil {
			log.Printf("[ArkHook] 清理 debugger fport 失败: %s -> %s, err=%v", localSpec, remoteSpec, rerr)
		}
	}()

	// 3. 建立 RFC6455 WebSocket 连接（ArkCompiler 极简 WsServer 需要带重试等待就绪）
	wsAttempts := 6
	wsInterval := 250 * time.Millisecond
	if waitForDebugger {
		wsAttempts = 16
		wsInterval = 200 * time.Millisecond
	}
	ws, err := dialArkWebSocketWithRetry(localPort, wsAttempts, wsInterval)
	if err != nil {
		return fmt.Errorf("连接 ArkTS Debugger WebSocket 失败: %w", err)
	}
	defer ws.Close()

	// 4. 启用调试器并请求暂停当前执行帧
	if err := ws.SendJSON(map[string]interface{}{"id": 1, "method": "Runtime.enable"}); err != nil {
		return fmt.Errorf("发送 Runtime.enable 失败: %w", err)
	}
	if err := ws.SendJSON(map[string]interface{}{"id": 2, "method": "Debugger.enable"}); err != nil {
		return fmt.Errorf("发送 Debugger.enable 失败: %w", err)
	}
	if err := ws.SendJSON(map[string]interface{}{"id": 3, "method": "Debugger.pause"}); err != nil {
		return fmt.Errorf("发送 Debugger.pause 失败: %w", err)
	}
	if waitForDebugger {
		if err := ws.SendJSON(map[string]interface{}{"id": 4, "method": "Runtime.runIfWaitingForDebugger"}); err != nil {
			return fmt.Errorf("发送 Runtime.runIfWaitingForDebugger 失败: %w", err)
		}
	}

	// 5. 等待 Debugger.paused 事件获取 callFrameId
	frameID, err := ws.waitForPaused(6 * time.Second)
	if err != nil {
		_ = ws.SendJSON(map[string]interface{}{"id": 999, "method": "Debugger.resume"})
		return fmt.Errorf("等待 ArkTS 进程暂停帧超时（请确认应用在前台或有活跃事件循环）: %w", err)
	}

	// 无论后续执行结果如何，都保证发送 resume 避免卡死 APP
	resumed := false
	defer func() {
		if !resumed {
			_ = ws.SendJSON(map[string]interface{}{"id": 999, "method": "Debugger.resume"})
		}
	}()

	// 6. 通过 Debugger.callFunctionOn 执行预编译 .abc 字节码
	abcBase64 := base64.StdEncoding.EncodeToString(abcBytes)
	if err := ws.SendJSON(map[string]interface{}{
		"id":     100,
		"method": "Debugger.callFunctionOn",
		"params": map[string]interface{}{
			"callFrameId":         frameID,
			"functionDeclaration": abcBase64,
			"returnByValue":       true,
		},
	}); err != nil {
		return fmt.Errorf("发送 Debugger.callFunctionOn 失败: %w", err)
	}

	evalResult, err := ws.waitForResponse(100, 5*time.Second)
	if err != nil {
		return fmt.Errorf("等待 Debugger.callFunctionOn 响应失败: %w", err)
	}
	if code, hasCode := evalResult["code"]; hasCode {
		return fmt.Errorf("ArkTS 执行字节码返回错误: code=%v, message=%v", code, evalResult["message"])
	}

	// 7. 立即恢复进程执行
	if err := ws.SendJSON(map[string]interface{}{"id": 200, "method": "Debugger.resume"}); err != nil {
		return fmt.Errorf("发送 Debugger.resume 失败: %w", err)
	}
	resumed = true
	_, _ = ws.waitForResponse(200, 1500*time.Millisecond)

	// 8. 注入完成后主动关闭调试器会话，避免 ArkTS VM 停留在调试模式影响主线程/RNOH 时序
	_ = ws.SendJSON(map[string]interface{}{"id": 201, "method": "Debugger.disable"})
	_, _ = ws.waitForResponse(201, 500*time.Millisecond)
	_ = ws.SendJSON(map[string]interface{}{"id": 202, "method": "Runtime.disable"})
	_, _ = ws.waitForResponse(202, 500*time.Millisecond)
	return nil
}

// arkWSConn 是兼容 ArkCompiler 极简 WsServer 的轻量 RFC6455 客户端。
type arkWSConn struct {
	conn   net.Conn
	reader *bufio.Reader
}

func dialArkWebSocketWithRetry(port int, attempts int, interval time.Duration) (*arkWSConn, error) {
	var lastErr error
	for i := 0; i < attempts; i++ {
		if i > 0 {
			time.Sleep(interval)
		}
		ws, err := dialArkWebSocket(port)
		if err == nil {
			return ws, nil
		}
		lastErr = err
	}
	return nil, lastErr
}

func dialArkWebSocket(port int) (*arkWSConn, error) {
	addr := fmt.Sprintf("127.0.0.1:%d", port)
	conn, err := net.DialTimeout("tcp", addr, 2*time.Second)
	if err != nil {
		return nil, err
	}

	keyBytes := make([]byte, 16)
	if _, err := rand.Read(keyBytes); err != nil {
		conn.Close()
		return nil, err
	}
	wsKey := base64.StdEncoding.EncodeToString(keyBytes)

	req := fmt.Sprintf(
		"GET / HTTP/1.1\r\n"+
			"Host: %s\r\n"+
			"Upgrade: websocket\r\n"+
			"Connection: Upgrade\r\n"+
			"Sec-WebSocket-Key: %s\r\n"+
			"Sec-WebSocket-Version: 13\r\n\r\n",
		addr, wsKey,
	)

	_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
	if _, err := conn.Write([]byte(req)); err != nil {
		conn.Close()
		return nil, err
	}

	reader := bufio.NewReaderSize(conn, 64*1024)
	statusLine, err := reader.ReadString('\n')
	if err != nil {
		conn.Close()
		return nil, fmt.Errorf("读取 WebSocket 握手响应失败: %w", err)
	}
	if !strings.Contains(statusLine, "101") {
		conn.Close()
		return nil, fmt.Errorf("WebSocket 握手未返回 101: %s", strings.TrimSpace(statusLine))
	}
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			conn.Close()
			return nil, fmt.Errorf("读取 WebSocket 握手头失败: %w", err)
		}
		if line == "\r\n" || line == "\n" {
			break
		}
	}
	_ = conn.SetDeadline(time.Time{})
	return &arkWSConn{conn: conn, reader: reader}, nil
}

func (w *arkWSConn) Close() error {
	if w == nil || w.conn == nil {
		return nil
	}
	return w.conn.Close()
}

func (w *arkWSConn) SendJSON(v interface{}) error {
	payload, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return writeWSFrame(w.conn, 0x1, payload, true)
}

func (w *arkWSConn) ReadText(timeout time.Duration) (string, error) {
	if timeout > 0 {
		_ = w.conn.SetReadDeadline(time.Now().Add(timeout))
	}
	for {
		opcode, payload, err := readWSFrame(w.reader)
		if err != nil {
			return "", err
		}
		switch opcode {
		case 0x1: // text
			return string(payload), nil
		case 0x8: // close
			return "", io.EOF
		case 0x9: // ping -> pong
			_ = writeWSFrame(w.conn, 0xA, payload, true)
		case 0xA: // pong
		default:
			// ignore binary/continuation
		}
	}
}

func (w *arkWSConn) waitForPaused(timeout time.Duration) (string, error) {
	deadline := time.Now().Add(timeout)
	for {
		rem := time.Until(deadline)
		if rem <= 0 {
			return "", fmt.Errorf("timeout")
		}
		text, err := w.ReadText(rem)
		if err != nil {
			return "", err
		}
		var msg struct {
			Method string `json:"method"`
			Params struct {
				CallFrames []struct {
					CallFrameID string `json:"callFrameId"`
				} `json:"callFrames"`
			} `json:"params"`
		}
		if err := json.Unmarshal([]byte(text), &msg); err != nil {
			continue
		}
		if msg.Method == "Debugger.paused" {
			if len(msg.Params.CallFrames) > 0 && msg.Params.CallFrames[0].CallFrameID != "" {
				return msg.Params.CallFrames[0].CallFrameID, nil
			}
			return "0", nil
		}
	}
}

func (w *arkWSConn) waitForResponse(targetID int, timeout time.Duration) (map[string]interface{}, error) {
	deadline := time.Now().Add(timeout)
	for {
		rem := time.Until(deadline)
		if rem <= 0 {
			return nil, fmt.Errorf("timeout waiting for id=%d", targetID)
		}
		text, err := w.ReadText(rem)
		if err != nil {
			return nil, err
		}
		var msg struct {
			ID     int                    `json:"id"`
			Result map[string]interface{} `json:"result"`
		}
		if err := json.Unmarshal([]byte(text), &msg); err != nil {
			continue
		}
		if msg.ID == targetID {
			return msg.Result, nil
		}
	}
}

func writeWSFrame(w io.Writer, opcode byte, payload []byte, masked bool) error {
	header := make([]byte, 0, 14)
	header = append(header, 0x80|(opcode&0x0f))

	maskBit := byte(0)
	if masked {
		maskBit = 0x80
	}
	n := len(payload)
	switch {
	case n < 126:
		header = append(header, maskBit|byte(n))
	case n < 65536:
		header = append(header, maskBit|126)
		var ext [2]byte
		binary.BigEndian.PutUint16(ext[:], uint16(n))
		header = append(header, ext[:]...)
	default:
		header = append(header, maskBit|127)
		var ext [8]byte
		binary.BigEndian.PutUint64(ext[:], uint64(n))
		header = append(header, ext[:]...)
	}

	var maskKey [4]byte
	if masked {
		if _, err := rand.Read(maskKey[:]); err != nil {
			return err
		}
		header = append(header, maskKey[:]...)
	}

	out := make([]byte, len(header)+n)
	copy(out, header)
	if masked {
		for i := 0; i < n; i++ {
			out[len(header)+i] = payload[i] ^ maskKey[i%4]
		}
	} else {
		copy(out[len(header):], payload)
	}
	_, err := w.Write(out)
	return err
}

func readWSFrame(r io.Reader) (byte, []byte, error) {
	var head [2]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return 0, nil, err
	}
	opcode := head[0] & 0x0f
	masked := (head[1] & 0x80) != 0
	length := uint64(head[1] & 0x7f)

	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = binary.BigEndian.Uint64(ext[:])
	}

	var maskKey [4]byte
	if masked {
		if _, err := io.ReadFull(r, maskKey[:]); err != nil {
			return 0, nil, err
		}
	}

	if length > 64*1024*1024 {
		return 0, nil, fmt.Errorf("websocket frame too large: %d", length)
	}

	payload := make([]byte, length)
	if _, err := io.ReadFull(r, payload); err != nil {
		return 0, nil, err
	}
	if masked {
		for i := range payload {
			payload[i] ^= maskKey[i%4]
		}
	}
	return opcode, payload, nil
}
