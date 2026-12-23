package cacheextract

import (
	"strings"
	"testing"
)

func TestMutateKVXML_AndroidUpdateAndDelete(t *testing.T) {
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
	next, err := MutateKVXML(raw, map[string]string{"user": "jerry", "age": "20"}, []string{"ok"})
	if err != nil {
		t.Fatal(err)
	}
	items := ParseKVXML("user.xml", next)
	got := map[string]Item{}
	for _, it := range items {
		got[it.Key] = it
	}
	if got["user"].Value != "jerry" || got["age"].Value != "20" {
		t.Fatalf("got=%v xml=%s", got, next)
	}
	if _, ok := got["ok"]; ok {
		t.Fatal("ok should be deleted")
	}
	if got["tags"].Kind != "set" {
		t.Fatalf("tags kind=%s", got["tags"].Kind)
	}
	if !strings.Contains(string(next), `name="age"`) {
		t.Fatalf("lost android name attr: %s", next)
	}
}

func TestMutateKVXML_HarmonyUpdate(t *testing.T) {
	raw := []byte(`<?xml version="1.0" encoding="UTF-8"?>
<preferences version="1.0">
    <string key="theme">dark</string>
    <int key="count" value="3"/>
</preferences>`)
	next, err := MutateKVXML(raw, map[string]string{"theme": "light", "count": "9"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	items := ParseKVXML("mystore", next)
	got := map[string]string{}
	for _, it := range items {
		got[it.Key] = it.Value
	}
	if got["theme"] != "light" || got["count"] != "9" {
		t.Fatalf("got=%v xml=%s", got, next)
	}
	if !strings.Contains(string(next), `key="theme"`) {
		t.Fatalf("lost harmony key attr: %s", next)
	}
}

func TestMutateKVXML_RejectSetEditAndBadInt(t *testing.T) {
	raw := []byte(`<map><int name="age" value="18" /><set name="tags"><string>a</string></set></map>`)
	if _, err := MutateKVXML(raw, map[string]string{"tags": "x"}, nil); err == nil {
		t.Fatal("set edit should fail")
	}
	if _, err := MutateKVXML(raw, map[string]string{"age": "x"}, nil); err == nil {
		t.Fatal("bad int should fail")
	}
	next, err := MutateKVXML(raw, nil, []string{"tags"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(next), "tags") {
		t.Fatalf("set not deleted: %s", next)
	}
}

func TestAllowedWritePath(t *testing.T) {
	if !allowedWritePath("android", "shared_prefs/user.xml") || allowedWritePath("android", "shared_prefs/../x.xml") {
		t.Fatal("android path guard")
	}
	if !allowedWritePath("harmonyos", "data/storage/el2/base/preferences/mystore") {
		t.Fatal("harmony preferences path")
	}
	if allowedWritePath("harmonyos", "data/storage/el2/base/../x.xml") {
		t.Fatal("harmony traversal")
	}
}
