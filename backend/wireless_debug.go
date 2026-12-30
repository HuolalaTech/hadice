package backend

import (
	"fmt"
	"net"
	"strings"

	"Hadice/backend/adb"
	"Hadice/backend/device"
	"Hadice/backend/hdc"
)

const (
	wirelessModeConnectOnly    = "connectOnly"
	wirelessModePairAndConnect = "pairAndConnect"
	pairCodeLength             = 6
)

type WirelessDebugRequest struct {
	Platform    string `json:"platform"`
	Mode        string `json:"mode"`
	Host        string `json:"host"`
	PairPort    string `json:"pairPort,omitempty"`
	PairCode    string `json:"pairCode,omitempty"`
	ConnectPort string `json:"connectPort,omitempty"`
	Address     string `json:"address,omitempty"`
}

type WirelessDebugResult struct {
	Success    bool            `json:"success"`
	Output     string          `json:"output"`
	Error      string          `json:"error,omitempty"`
	ConnectKey string          `json:"connectKey,omitempty"`
	Platform   device.Platform `json:"platform"`
}

type wirelessCommandPlan struct {
	Platform    device.Platform
	PairArgs    []string
	ConnectArgs []string
	ConnectKey  string
}

func buildWirelessDebugPlan(req WirelessDebugRequest) (*wirelessCommandPlan, error) {
	platform := strings.TrimSpace(req.Platform)
	mode := strings.TrimSpace(req.Mode)

	switch platform {
	case string(device.PlatformAndroid):
		address := strings.TrimSpace(req.Address)
		if address == "" {
			address = joinHostPort(strings.TrimSpace(req.Host), strings.TrimSpace(req.ConnectPort))
		}
		if strings.Contains(address, "：") {
			return nil, fmt.Errorf("IP地址和端口中不能使用中文冒号，请使用英文冒号 :")
		}
		if address == "" {
			return nil, fmt.Errorf("请输入安卓设备 IP:端口")
		}
		if mode == "" {
			mode = wirelessModeConnectOnly
		}
		plan := &wirelessCommandPlan{
			Platform:    device.PlatformAndroid,
			ConnectArgs: []string{"connect", address},
			ConnectKey:  address,
		}
		switch mode {
		case wirelessModeConnectOnly:
			return plan, nil
		case wirelessModePairAndConnect:
			// 手机「使用配对码配对设备」弹窗里的端口与连接端口不同，必须先 pair 再 connect。
			host := hostFromAddress(address)
			if host == "" {
				return nil, fmt.Errorf("无法从 %s 解析出 IP，请完整填写 IP:端口", address)
			}
			pairPort := strings.TrimSpace(req.PairPort)
			if pairPort == "" || strings.Trim(pairPort, "0123456789") != "" {
				return nil, fmt.Errorf("配对端口必须是数字（手机“使用配对码配对设备”弹窗中的端口）")
			}
			pairCode := normalizePairCode(req.PairCode)
			if len(pairCode) != pairCodeLength {
				return nil, fmt.Errorf("请输入 %d 位数字配对码", pairCodeLength)
			}
			plan.PairArgs = []string{"pair", joinHostPort(host, pairPort), pairCode}
			return plan, nil
		default:
			return nil, fmt.Errorf("未知安卓无线调试模式: %s", mode)
		}

	case string(device.PlatformHarmonyOS):
		address := strings.TrimSpace(req.Address)
		if address == "" {
			address = joinHostPort(strings.TrimSpace(req.Host), strings.TrimSpace(req.ConnectPort))
		}
		if strings.Contains(address, "：") {
			return nil, fmt.Errorf("IP地址和端口中不能使用中文冒号，请使用英文冒号 :")
		}
		if strings.TrimSpace(address) == "" {
			return nil, fmt.Errorf("请输入鸿蒙设备 IP:端口")
		}
		return &wirelessCommandPlan{
			Platform:    device.PlatformHarmonyOS,
			ConnectArgs: []string{"tconn", address},
			ConnectKey:  address,
		}, nil
	default:
		return nil, fmt.Errorf("不支持的平台: %s", platform)
	}
}

func joinHostPort(host string, port string) string {
	host = strings.TrimSpace(host)
	port = strings.TrimSpace(port)
	if host == "" || port == "" {
		return strings.TrimSpace(host + port)
	}
	return fmt.Sprintf("%s:%s", host, port)
}

// hostFromAddress 从 IP:端口 中取出 IP，兼容 IPv6 的 [::1]:port 写法。
func hostFromAddress(address string) string {
	address = strings.TrimSpace(address)
	if address == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(address); err == nil {
		return host
	}
	return address
}

// normalizePairCode 只保留配对码里的数字，便于用户直接粘贴。
func normalizePairCode(code string) string {
	var b strings.Builder
	for _, r := range code {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func adbCommandSucceeded(output string) bool {
	lower := strings.ToLower(output)
	if strings.Contains(lower, "failed") ||
		strings.Contains(lower, "cannot") ||
		strings.Contains(lower, "unable") ||
		strings.Contains(lower, "error") {
		return false
	}
	return true
}

// ConnectWirelessDebugDevice 连接无线调试设备。
func (a *App) ConnectWirelessDebugDevice(req WirelessDebugRequest) (*WirelessDebugResult, error) {
	plan, err := buildWirelessDebugPlan(req)
	if err != nil {
		return nil, err
	}

	switch plan.Platform {
	case device.PlatformAndroid:
		outputs := make([]string, 0, 2)
		if len(plan.PairArgs) > 0 {
			pairResult, pairErr := adb.ExecuteAdb(plan.PairArgs)
			if pairResult != nil && pairResult.Output != "" {
				outputs = append(outputs, pairResult.Output)
			}
			if pairErr != nil {
				return &WirelessDebugResult{
					Success:    false,
					Output:     strings.Join(outputs, "\n"),
					Error:      pairResultError(pairResult, pairErr),
					ConnectKey: plan.ConnectKey,
					Platform:   plan.Platform,
				}, nil
			}
			if pairResult != nil && !adbCommandSucceeded(pairResult.Output) {
				return &WirelessDebugResult{
					Success:    false,
					Output:     strings.Join(outputs, "\n"),
					Error:      pairResult.Output,
					ConnectKey: plan.ConnectKey,
					Platform:   plan.Platform,
				}, nil
			}
		}

		connectResult, connectErr := adb.ExecuteAdb(plan.ConnectArgs)
		if connectResult != nil && connectResult.Output != "" {
			outputs = append(outputs, connectResult.Output)
		}
		if connectErr != nil {
			return &WirelessDebugResult{
				Success:    false,
				Output:     strings.Join(outputs, "\n"),
				Error:      pairResultError(connectResult, connectErr),
				ConnectKey: plan.ConnectKey,
				Platform:   plan.Platform,
			}, nil
		}
		success := connectResult != nil && connectResult.Success && adbCommandSucceeded(connectResult.Output)
		errText := ""
		if !success && connectResult != nil {
			errText = connectResult.Output
			if connectResult.Error != "" {
				errText = connectResult.Error
			}
			if len(plan.PairArgs) > 0 {
				errText += "\n配对已完成，若手机上的连接端口已变化，请刷新端口后重试。"
			}
		}
		return &WirelessDebugResult{
			Success:    success,
			Output:     strings.Join(outputs, "\n"),
			Error:      errText,
			ConnectKey: plan.ConnectKey,
			Platform:   plan.Platform,
		}, nil

	case device.PlatformHarmonyOS:
		result, err := hdc.ConnectDevice(plan.ConnectKey)
		if err != nil {
			return &WirelessDebugResult{
				Success:    false,
				Error:      err.Error(),
				ConnectKey: plan.ConnectKey,
				Platform:   plan.Platform,
			}, nil
		}
		return &WirelessDebugResult{
			Success:    result.Success,
			Output:     result.Output,
			Error:      result.Error,
			ConnectKey: plan.ConnectKey,
			Platform:   plan.Platform,
		}, nil
	}

	return nil, fmt.Errorf("不支持的平台: %s", plan.Platform)
}

func pairResultError(result *adb.AdbResult, err error) string {
	if result != nil {
		if result.Error != "" {
			return result.Error
		}
		if result.Output != "" {
			return result.Output
		}
	}
	return err.Error()
}
