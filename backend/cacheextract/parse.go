package cacheextract

import (
	"encoding/json"
	"encoding/xml"
	"io"
	"strings"
)

// Item 一条 KV。Store 为来源文件名，Path 为沙箱内完整相对路径。
type Item struct {
	Store string `json:"store"`
	Path  string `json:"path"`
	Key   string `json:"key"`
	Value string `json:"value"`
	Kind  string `json:"kind"`
}

type xmlFrame struct {
	name     string
	key      string
	valueAtt string
	text     strings.Builder
	kids     []string
	isSet    bool
}

// ParseKVXML 解析 Android shared_prefs 与鸿蒙 Preferences 的 XML KV。
func ParseKVXML(store string, data []byte) []Item {
	dec := xml.NewDecoder(strings.NewReader(string(data)))
	dec.Strict = false
	var stack []*xmlFrame
	var out []Item

	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return out
		}
		switch t := tok.(type) {
		case xml.StartElement:
			f := &xmlFrame{name: t.Name.Local}
			for _, a := range t.Attr {
				switch a.Name.Local {
				case "name", "key":
					if f.key == "" {
						f.key = a.Value
					}
				case "value":
					f.valueAtt = a.Value
				}
			}
			if f.name == "set" || f.name == "string-array" {
				f.isSet = true
			}
			stack = append(stack, f)
		case xml.CharData:
			if n := len(stack); n > 0 {
				stack[n-1].text.Write(t)
			}
		case xml.EndElement:
			if len(stack) == 0 {
				continue
			}
			f := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			text := strings.TrimSpace(f.text.String())
			val := f.valueAtt
			if f.isSet {
				b, _ := json.Marshal(f.kids)
				val = string(b)
			} else if val == "" {
				val = text
			}
			if f.key != "" {
				out = append(out, Item{Store: store, Key: f.key, Value: val, Kind: f.name})
				continue
			}
			if n := len(stack); n > 0 && stack[n-1].isSet {
				item := text
				if item == "" {
					item = f.valueAtt
				}
				stack[n-1].kids = append(stack[n-1].kids, item)
			}
		}
	}
	return out
}
