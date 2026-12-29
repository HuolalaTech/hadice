package backend

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"Hadice/backend/adb"
	"Hadice/backend/device"
	"Hadice/backend/hdc"
	"Hadice/backend/scrcpy"
)

var clipboardMirrorMu sync.Mutex

const maxMirrorText = 64 * 1024
const clipKeepIdle = 8 * time.Second

var (
	clipKeepSn       string
	clipLastOp       time.Time
	clipDrainStop    chan struct{}
	clipDrainDone    chan struct{}
	clipIdleOnce     sync.Once
	androidStreaming sync.Map
)

func markAndroidStreaming(deviceSn string, on bool) {
	if on {
		androidStreaming.Store(deviceSn, true)
		return
	}
	androidStreaming.Delete(deviceSn)
}

func isAndroidStreaming(deviceSn string) bool {
	_, ok := androidStreaming.Load(deviceSn)
	return ok
}

type MirrorClipboardResult struct {
	Success bool   `json:"success"`
	Text    string `json:"text,omitempty"`
	Error   string `json:"error,omitempty"`
}

func clipMirrorText(text string) string {
	if len(text) <= maxMirrorText {
		return text
	}
	return text[:maxMirrorText]
}

func (a *App) InjectMirrorText(deviceSn string, text string, x int, y int) (map[string]interface{}, error) {
	text = clipMirrorText(text)
	if strings.TrimSpace(text) == "" && text == "" {
		return NewErrorResponseWithMsg("输入内容为空"), nil
	}
	platform := deviceManager.GetDevicePlatform(deviceSn)
	if platform == device.PlatformAndroid {
		control := getAndroidControlChannel(deviceSn)
		if control != nil {
			if err := control.SendInjectText(text); err != nil {
				return NewErrorResponse(err), err
			}
			return NewSimpleSuccessResponse(), nil
		}
		return NewErrorResponseWithMsg("请先开始投屏再输入"), nil
	}
	if x <= 0 {
		x = 1
	}
	if y <= 0 {
		y = 1
	}
	result, err := hdc.ExecuteHdc([]string{
		"-t", deviceSn, "shell", "uitest", "uiInput", "inputText",
		fmt.Sprintf("%d", x), fmt.Sprintf("%d", y), text,
	})
	if err != nil {
		return NewErrorResponse(err), err
	}
	if result != nil && !result.Success {
		return NewErrorResponseWithMsg(result.Error), nil
	}
	return NewSimpleSuccessResponse(), nil
}

func (a *App) SetMirrorClipboard(deviceSn string, text string, paste bool) (map[string]interface{}, error) {
	text = clipMirrorText(text)
	platform := deviceManager.GetDevicePlatform(deviceSn)
	if platform == device.PlatformAndroid {
		control, err := ensureAndroidControl(deviceSn)
		if err != nil {
			return NewErrorResponseWithMsg(err.Error()), nil
		}
		if err := control.SendSetClipboard(text, paste); err != nil {
			return NewErrorResponse(err), err
		}
		time.Sleep(250 * time.Millisecond)
		return NewSimpleSuccessResponse(), nil
	}
	if paste {
		resp, err := a.InjectMirrorText(deviceSn, text, 1, 1)
		return resp, err
	}
	return NewErrorResponseWithMsg("鸿蒙暂不支持写入系统剪贴板，已改为向当前焦点输入"), nil
}

func (a *App) GetMirrorClipboard(deviceSn string) (*MirrorClipboardResult, error) {
	platform := deviceManager.GetDevicePlatform(deviceSn)
	if platform == device.PlatformAndroid {
		control, err := ensureAndroidControl(deviceSn)
		if err == nil && control != nil {
			text, getErr := control.GetClipboard()
			if getErr == nil {
				return &MirrorClipboardResult{Success: true, Text: text}, nil
			}
		}
		text, err := readAndroidClipboard(deviceSn)
		if err != nil {
			return &MirrorClipboardResult{Success: false, Error: err.Error()}, nil
		}
		return &MirrorClipboardResult{Success: true, Text: text}, nil
	}
	return &MirrorClipboardResult{Success: false, Error: "鸿蒙取回失败，键盘输入仍可用"}, nil
}

func (a *App) PressMirrorNamedKey(deviceSn string, name string) (map[string]interface{}, error) {
	platform := deviceManager.GetDevicePlatform(deviceSn)
	androidCode, harmonyCode, ok := mirrorNamedKey(name)
	if !ok {
		return NewErrorResponseWithMsg("不支持的按键"), nil
	}
	if platform == device.PlatformAndroid {
		control := getAndroidControlChannel(deviceSn)
		if control != nil {
			if err := control.SendKeyEvent(scrcpy.ActionDown, androidCode); err != nil {
				return NewErrorResponse(err), err
			}
			if err := control.SendKeyEvent(scrcpy.ActionUp, androidCode); err != nil {
				return NewErrorResponse(err), err
			}
			return NewSimpleSuccessResponse(), nil
		}
		return executeAndroidKeyCommand(deviceSn, androidCode)
	}
	return executeKeyPressAndRelease(deviceSn, harmonyCode, name)
}

func mirrorNamedKey(name string) (androidCode int, harmonyCode int, ok bool) {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "backspace":
		return 67, 2055, true
	case "enter":
		return 66, 2054, true
	case "tab":
		return 61, 2049, true
	case "arrowup", "up":
		return 19, 2012, true
	case "arrowdown", "down":
		return 20, 2013, true
	case "arrowleft", "left":
		return 21, 2014, true
	case "arrowright", "right":
		return 22, 2015, true
	case "escape":
		return 111, 2070, true
	default:
		return 0, 0, false
	}
}

// ponytail: 剪贴板复用 scrcpy 会话并丢弃画面；空闲 8 秒且未投屏才停。升级路径是 control-only（video=false）。
func ensureAndroidControl(deviceSn string) (*scrcpy.ControlChannel, error) {
	clipboardMirrorMu.Lock()
	defer clipboardMirrorMu.Unlock()
	if clipKeepSn != "" && clipKeepSn != deviceSn && !isAndroidStreaming(clipKeepSn) {
		stopClipSessionLocked(clipKeepSn)
	}
	control := getAndroidControlChannel(deviceSn)
	if control == nil {
		manager := scrcpy.GetManager()
		if _, err := manager.StartMirror(context.Background(), deviceSn, scrcpy.DefaultOptions(), nil); err != nil {
			return nil, fmt.Errorf("启动剪贴板通道失败: %v", err)
		}
		control = manager.GetControlChannel(deviceSn)
		if control == nil {
			_ = manager.StopMirror(deviceSn)
			return nil, fmt.Errorf("剪贴板通道未就绪")
		}
	}
	clipKeepSn = deviceSn
	clipLastOp = time.Now()
	if !isAndroidStreaming(deviceSn) {
		startClipDrainLocked(deviceSn)
	}
	startClipIdleWatch()
	return control, nil
}

func startClipDrainLocked(deviceSn string) {
	if clipDrainStop != nil {
		return
	}
	stop := make(chan struct{})
	done := make(chan struct{})
	clipDrainStop = stop
	clipDrainDone = done
	go func() {
		defer close(done)
		manager := scrcpy.GetManager()
		for {
			select {
			case <-stop:
				return
			default:
				if _, err := manager.ReadFrame(deviceSn); err != nil {
					return
				}
			}
		}
	}()
}

func pauseClipDrain() {
	clipboardMirrorMu.Lock()
	stop := clipDrainStop
	done := clipDrainDone
	clipDrainStop = nil
	clipDrainDone = nil
	clipboardMirrorMu.Unlock()
	if stop != nil {
		close(stop)
	}
	if done != nil {
		select {
		case <-done:
		case <-time.After(1500 * time.Millisecond):
		}
	}
}

func stopClipSessionLocked(deviceSn string) {
	stop := clipDrainStop
	done := clipDrainDone
	clipDrainStop = nil
	clipDrainDone = nil
	if stop != nil {
		close(stop)
	}
	if clipKeepSn == deviceSn {
		clipKeepSn = ""
	}
	if !isAndroidStreaming(deviceSn) {
		_ = scrcpy.GetManager().StopMirror(deviceSn)
	}
	if done != nil {
		clipboardMirrorMu.Unlock()
		select {
		case <-done:
		case <-time.After(1500 * time.Millisecond):
		}
		clipboardMirrorMu.Lock()
	}
}

func startClipIdleWatch() {
	clipIdleOnce.Do(func() {
		go func() {
			for {
				time.Sleep(2 * time.Second)
				clipboardMirrorMu.Lock()
				sn := clipKeepSn
				idle := sn != "" && !isAndroidStreaming(sn) && time.Since(clipLastOp) >= clipKeepIdle
				if idle {
					stopClipSessionLocked(sn)
				}
				clipboardMirrorMu.Unlock()
			}
		}()
	})
}

func resumeClipDrainIfKept(deviceSn string) {
	clipboardMirrorMu.Lock()
	defer clipboardMirrorMu.Unlock()
	if clipKeepSn != deviceSn || isAndroidStreaming(deviceSn) {
		return
	}
	if getAndroidControlChannel(deviceSn) == nil {
		return
	}
	startClipDrainLocked(deviceSn)
}

func readAndroidClipboard(deviceSn string) (string, error) {
	cmds := [][]string{
		{"-s", deviceSn, "shell", "cmd", "clipboard", "get-text"},
		{"-s", deviceSn, "shell", "cmd", "clipboard", "get"},
	}
	var last string
	for _, args := range cmds {
		r, err := adb.ExecuteAdb(args)
		if err != nil || r == nil {
			continue
		}
		out := strings.TrimSpace(r.Output)
		if out == "" || strings.Contains(strings.ToLower(out), "unknown") || strings.Contains(out, "Error") {
			last = out
			continue
		}
		return clipMirrorText(out), nil
	}
	if last == "" {
		last = "读取安卓剪贴板失败"
	}
	return "", fmt.Errorf("%s", last)
}
