package cacheextract

import "testing"

func TestParseKVXML_AndroidMap(t *testing.T) {
	raw := []byte(`<?xml version='1.0' encoding='utf-8' standalone='yes' ?>
<map>
    <string name="user">tom</string>
    <int name="age" value="18" />
    <boolean name="ok" value="true" />
    <set name="tags">
        <string>a</string>
        <string>b</string>
    </set>
</map>`)
	items := ParseKVXML("user.xml", raw)
	got := map[string]string{}
	for _, it := range items {
		got[it.Key] = it.Value
		if it.Store != "user.xml" {
			t.Fatalf("store=%s", it.Store)
		}
	}
	if got["user"] != "tom" || got["age"] != "18" || got["ok"] != "true" {
		t.Fatalf("got=%v", got)
	}
	if got["tags"] != `["a","b"]` {
		t.Fatalf("tags=%s", got["tags"])
	}
}

func TestParseKVXML_HarmonyPreferences(t *testing.T) {
	raw := []byte(`<?xml version="1.0" encoding="UTF-8"?>
<preferences version="1.0">
    <string key="theme">dark</string>
    <int key="count" value="3"/>
</preferences>`)
	items := ParseKVXML("mystore", raw)
	got := map[string]string{}
	for _, it := range items {
		got[it.Key] = it.Value
	}
	if got["theme"] != "dark" || got["count"] != "3" {
		t.Fatalf("got=%v items=%v", got, items)
	}
}

func TestValidPackageName(t *testing.T) {
	if !ValidPackageName("com.foo.bar") || ValidPackageName("com.foo;rm") || ValidPackageName("../x") {
		t.Fatal("package name guard")
	}
}
