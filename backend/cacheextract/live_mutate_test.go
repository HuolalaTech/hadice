package cacheextract

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"Hadice/backend/adb"
	"Hadice/backend/hdc"
)

func TestLiveMutateAndroidAndHarmony(t *testing.T) {
	if os.Getenv("HADICE_LIVE_CACHE") != "1" {
		t.Skip("set HADICE_LIVE_CACHE=1 to run device mutate check")
	}
	bin := filepath.Join("..", "..", "assets", "darwin", runtime.GOARCH, "bin")
	adb.SetBinDir(bin)
	hdc.SetBinDir(bin)

	androidID := os.Getenv("HADICE_ANDROID_ID")
	androidPkg := os.Getenv("HADICE_ANDROID_PKG")
	harmonyID := os.Getenv("HADICE_HARMONY_ID")
	harmonyPkg := os.Getenv("HADICE_HARMONY_PKG")
	if androidID == "" || androidPkg == "" || harmonyID == "" || harmonyPkg == "" {
		t.Fatal("missing device or package env")
	}

	androidPath := "shared_prefs/hadice_probe.xml"
	androidXML := []byte(`<?xml version='1.0' encoding='utf-8' standalone='yes' ?>
<map>
    <string name="user">tom</string>
    <int name="age" value="18" />
    <string name="keep">yes</string>
</map>`)
	if err := writeSandboxFile(androidID, "android", androidPkg, androidPath, androidXML); err != nil {
		t.Fatalf("android seed: %v", err)
	}
	if err := UpdateKey(androidID, "android", androidPkg, androidPath, "user", "jerry"); err != nil {
		t.Fatalf("android update: %v", err)
	}
	if err := DeleteKeys(androidID, "android", androidPkg, []KeyRef{{Path: androidPath, Key: "age"}, {Path: androidPath, Key: "keep"}}); err != nil {
		t.Fatalf("android delete: %v", err)
	}
	body, err := readSandboxFile(androidID, "android", androidPkg, androidPath)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, it := range ParseKVXML("hadice_probe.xml", []byte(body)) {
		got[it.Key] = it.Value
	}
	if got["user"] != "jerry" || got["age"] != "" || got["keep"] != "" {
		t.Fatalf("android leftover=%v xml=%s", got, body)
	}
	_, _ = adb.ExecuteAdbWithTimeout([]string{"-s", androidID, "shell", "run-as", androidPkg, "rm", androidPath}, 8e9)

	harmonyPath := "data/storage/el2/base/preferences/hadice_probe"
	harmonyXML := []byte(`<?xml version="1.0" encoding="UTF-8"?>
<preferences version="1.0">
    <string key="theme">dark</string>
    <int key="count" value="3"/>
    <string key="keep">yes</string>
</preferences>`)
	if err := writeSandboxFile(harmonyID, "harmonyos", harmonyPkg, harmonyPath, harmonyXML); err != nil {
		t.Fatalf("harmony seed: %v", err)
	}
	if err := UpdateKey(harmonyID, "harmonyos", harmonyPkg, harmonyPath, "theme", "light"); err != nil {
		t.Fatalf("harmony update: %v", err)
	}
	if err := DeleteKeys(harmonyID, "harmonyos", harmonyPkg, []KeyRef{{Path: harmonyPath, Key: "count"}, {Path: harmonyPath, Key: "keep"}}); err != nil {
		t.Fatalf("harmony delete: %v", err)
	}
	body, err = readSandboxFile(harmonyID, "harmonyos", harmonyPkg, harmonyPath)
	if err != nil {
		t.Fatal(err)
	}
	got = map[string]string{}
	for _, it := range ParseKVXML("hadice_probe", []byte(body)) {
		got[it.Key] = it.Value
	}
	if got["theme"] != "light" || got["count"] != "" || got["keep"] != "" {
		t.Fatalf("harmony leftover=%v xml=%s", got, body)
	}
	_, _ = hdc.ExecuteHdcWithTimeout([]string{"-t", harmonyID, "shell", "-b", harmonyPkg, "rm", harmonyPath}, 8e9)
}
