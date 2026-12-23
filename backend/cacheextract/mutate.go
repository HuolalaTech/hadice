package cacheextract

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"strconv"
	"strings"
)

type xmlNode struct {
	name     string
	attrs    []xml.Attr
	text     string
	children []*xmlNode
}

// MutateKVXML 按原节点改 Value 或删 Key，保留类型。
func MutateKVXML(data []byte, updates map[string]string, deletes []string) ([]byte, error) {
	decl, root, err := parseXMLTree(data)
	if err != nil {
		return nil, err
	}
	del := map[string]bool{}
	for _, key := range deletes {
		if key == "" {
			return nil, fmt.Errorf("Key 不能为空")
		}
		del[key] = true
	}
	found := map[string]bool{}
	if err := mutateNode(root, updates, del, found); err != nil {
		return nil, err
	}
	for key := range updates {
		if !found[key] {
			return nil, fmt.Errorf("未找到 Key: %s", key)
		}
	}
	for _, key := range deletes {
		if !found[key] {
			return nil, fmt.Errorf("未找到 Key: %s", key)
		}
	}
	return encodeXML(decl, root), nil
}

func mutateNode(n *xmlNode, updates map[string]string, del map[string]bool, found map[string]bool) error {
	kept := n.children[:0]
	for _, child := range n.children {
		key := nodeKey(child)
		if key != "" {
			if del[key] {
				found[key] = true
				continue
			}
			if value, ok := updates[key]; ok {
				if err := applyUpdate(child, value); err != nil {
					return err
				}
				found[key] = true
			}
		}
		if err := mutateNode(child, updates, del, found); err != nil {
			return err
		}
		kept = append(kept, child)
	}
	n.children = kept
	return nil
}

func applyUpdate(n *xmlNode, value string) error {
	if n.name == "set" || n.name == "string-array" {
		return fmt.Errorf("该类型暂不支持编辑")
	}
	if err := validateKindValue(n.name, value); err != nil {
		return err
	}
	if setAttr(n, "value", value) {
		return nil
	}
	n.text = value
	n.children = nil
	return nil
}

func validateKindValue(kind, value string) error {
	switch kind {
	case "int", "long":
		if _, err := strconv.ParseInt(value, 10, 64); err != nil {
			return fmt.Errorf("%s 类型需要整数", kind)
		}
	case "float":
		if _, err := strconv.ParseFloat(value, 64); err != nil {
			return fmt.Errorf("float 类型需要数字")
		}
	case "boolean":
		if value != "true" && value != "false" {
			return fmt.Errorf("boolean 类型只能是 true 或 false")
		}
	}
	return nil
}

func nodeKey(n *xmlNode) string {
	for _, a := range n.attrs {
		if a.Name.Local == "name" || a.Name.Local == "key" {
			return a.Value
		}
	}
	return ""
}

func setAttr(n *xmlNode, local, value string) bool {
	for i, a := range n.attrs {
		if a.Name.Local == local {
			n.attrs[i].Value = value
			return true
		}
	}
	return false
}

func parseXMLTree(data []byte) (string, *xmlNode, error) {
	decl, body := splitXMLDecl(data)
	dec := xml.NewDecoder(bytes.NewReader(body))
	dec.Strict = false
	var stack []*xmlNode
	var root *xmlNode
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", nil, fmt.Errorf("解析 XML 失败: %w", err)
		}
		switch t := tok.(type) {
		case xml.StartElement:
			n := &xmlNode{name: t.Name.Local, attrs: append([]xml.Attr(nil), t.Attr...)}
			if len(stack) == 0 {
				root = n
			} else {
				parent := stack[len(stack)-1]
				parent.children = append(parent.children, n)
			}
			stack = append(stack, n)
		case xml.CharData:
			if len(stack) == 0 {
				continue
			}
			text := string(t)
			if strings.TrimSpace(text) == "" && len(stack[len(stack)-1].children) > 0 {
				continue
			}
			stack[len(stack)-1].text += text
		case xml.EndElement:
			if len(stack) == 0 {
				continue
			}
			stack = stack[:len(stack)-1]
		}
	}
	if root == nil {
		return "", nil, fmt.Errorf("XML 无根节点")
	}
	return decl, root, nil
}

func splitXMLDecl(data []byte) (string, []byte) {
	trim := bytes.TrimSpace(data)
	if !bytes.HasPrefix(trim, []byte("<?xml")) {
		return "", data
	}
	end := bytes.Index(trim, []byte("?>"))
	if end < 0 {
		return "", data
	}
	return string(trim[:end+2]), trim[end+2:]
}

func encodeXML(decl string, root *xmlNode) []byte {
	var b strings.Builder
	if decl == "" {
		decl = `<?xml version="1.0" encoding="UTF-8"?>`
	}
	b.WriteString(decl)
	b.WriteByte('\n')
	writeNode(&b, root, 0)
	return []byte(b.String())
}

func writeNode(b *strings.Builder, n *xmlNode, indent int) {
	b.WriteString(strings.Repeat("    ", indent))
	b.WriteByte('<')
	b.WriteString(n.name)
	for _, a := range n.attrs {
		b.WriteByte(' ')
		if a.Name.Space != "" {
			b.WriteString(a.Name.Space)
			b.WriteByte(':')
		}
		b.WriteString(a.Name.Local)
		b.WriteString(`="`)
		_ = xml.EscapeText(b, []byte(a.Value))
		b.WriteByte('"')
	}
	if len(n.children) == 0 && n.text == "" {
		b.WriteString("/>\n")
		return
	}
	b.WriteByte('>')
	if len(n.children) == 0 {
		_ = xml.EscapeText(b, []byte(n.text))
		b.WriteString("</")
		b.WriteString(n.name)
		b.WriteString(">\n")
		return
	}
	b.WriteByte('\n')
	for _, child := range n.children {
		writeNode(b, child, indent+1)
	}
	b.WriteString(strings.Repeat("    ", indent))
	b.WriteString("</")
	b.WriteString(n.name)
	b.WriteString(">\n")
}
