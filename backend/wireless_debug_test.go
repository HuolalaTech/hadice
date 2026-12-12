package backend

import (
	"reflect"
	"testing"

	"Hadice/backend/device"
)

func TestBuildWirelessDebugPlanAndroidConnectOnly(t *testing.T) {
	plan, err := buildWirelessDebugPlan(WirelessDebugRequest{
		Platform: "android",
		Address:  "192.168.1.20:5555",
	})
	if err != nil {
		t.Fatalf("buildWirelessDebugPlan returned error: %v", err)
	}
	if plan.Platform != device.PlatformAndroid {
		t.Fatalf("platform = %q, want %q", plan.Platform, device.PlatformAndroid)
	}
	if plan.ConnectKey != "192.168.1.20:5555" {
		t.Fatalf("connect key = %q", plan.ConnectKey)
	}
	if len(plan.PairArgs) != 0 {
		t.Fatalf("pair args = %#v, want empty", plan.PairArgs)
	}
	if !reflect.DeepEqual(plan.ConnectArgs, []string{"connect", "192.168.1.20:5555"}) {
		t.Fatalf("connect args = %#v", plan.ConnectArgs)
	}
}

func TestBuildWirelessDebugPlanAndroidPairAndConnect(t *testing.T) {
	plan, err := buildWirelessDebugPlan(WirelessDebugRequest{
		Platform: "android",
		Mode:     "pairAndConnect",
		Address:  "192.168.1.20:34333",
		PairPort: "41234",
		PairCode: "123 456",
	})
	if err != nil {
		t.Fatalf("buildWirelessDebugPlan returned error: %v", err)
	}
	if !reflect.DeepEqual(plan.PairArgs, []string{"pair", "192.168.1.20:41234", "123456"}) {
		t.Fatalf("pair args = %#v", plan.PairArgs)
	}
	if !reflect.DeepEqual(plan.ConnectArgs, []string{"connect", "192.168.1.20:34333"}) {
		t.Fatalf("connect args = %#v", plan.ConnectArgs)
	}
	if plan.ConnectKey != "192.168.1.20:34333" {
		t.Fatalf("connect key = %q", plan.ConnectKey)
	}
}

func TestBuildWirelessDebugPlanPairValidation(t *testing.T) {
	tests := []struct {
		name string
		req  WirelessDebugRequest
	}{
		{
			name: "missing pair port",
			req:  WirelessDebugRequest{Platform: "android", Mode: "pairAndConnect", Address: "192.168.1.20:34333", PairCode: "123456"},
		},
		{
			name: "non numeric pair port",
			req:  WirelessDebugRequest{Platform: "android", Mode: "pairAndConnect", Address: "192.168.1.20:34333", PairPort: "41a34", PairCode: "123456"},
		},
		{
			name: "pair code too short",
			req:  WirelessDebugRequest{Platform: "android", Mode: "pairAndConnect", Address: "192.168.1.20:34333", PairPort: "41234", PairCode: "12345"},
		},
		{
			name: "unknown mode",
			req:  WirelessDebugRequest{Platform: "android", Mode: "pairOnly", Address: "192.168.1.20:34333"},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := buildWirelessDebugPlan(tt.req); err == nil {
				t.Fatalf("buildWirelessDebugPlan returned nil error")
			}
		})
	}
}

func TestHostFromAddress(t *testing.T) {
	tests := map[string]string{
		"192.168.1.20:34333":    "192.168.1.20",
		"[fe80::1]:34333":       "fe80::1",
		"Android.local:34333":   "Android.local",
		"192.168.1.20":          "192.168.1.20",
		"  192.168.1.20:34333 ": "192.168.1.20",
	}
	for address, want := range tests {
		if got := hostFromAddress(address); got != want {
			t.Fatalf("hostFromAddress(%q) = %q, want %q", address, got, want)
		}
	}
}

func TestNormalizePairCode(t *testing.T) {
	if got := normalizePairCode("12-34 56"); got != "123456" {
		t.Fatalf("normalizePairCode = %q", got)
	}
	if got := normalizePairCode("abcdef"); got != "" {
		t.Fatalf("normalizePairCode = %q, want empty", got)
	}
}

func TestBuildWirelessDebugPlanHarmonyOS(t *testing.T) {
	plan, err := buildWirelessDebugPlan(WirelessDebugRequest{
		Platform: "harmonyos",
		Address:  "192.168.1.30:8710",
	})
	if err != nil {
		t.Fatalf("buildWirelessDebugPlan returned error: %v", err)
	}
	if plan.Platform != device.PlatformHarmonyOS {
		t.Fatalf("platform = %q, want %q", plan.Platform, device.PlatformHarmonyOS)
	}
	if plan.ConnectKey != "192.168.1.30:8710" {
		t.Fatalf("connect key = %q", plan.ConnectKey)
	}
	if !reflect.DeepEqual(plan.ConnectArgs, []string{"tconn", "192.168.1.30:8710"}) {
		t.Fatalf("connect args = %#v", plan.ConnectArgs)
	}
}

func TestBuildWirelessDebugPlanValidation(t *testing.T) {
	tests := []struct {
		name string
		req  WirelessDebugRequest
	}{
		{
			name: "android missing address",
			req:  WirelessDebugRequest{Platform: "android"},
		},
		{
			name: "android fullwidth colon",
			req:  WirelessDebugRequest{Platform: "android", Address: "192.168.1.50：36000"},
		},
		{
			name: "harmony missing address",
			req:  WirelessDebugRequest{Platform: "harmonyos"},
		},
		{
			name: "harmony fullwidth colon",
			req:  WirelessDebugRequest{Platform: "harmonyos", Address: "192.168.1.50：36000"},
		},
		{
			name: "unknown platform",
			req:  WirelessDebugRequest{Platform: "ios"},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := buildWirelessDebugPlan(tt.req); err == nil {
				t.Fatalf("buildWirelessDebugPlan returned nil error")
			}
		})
	}
}
