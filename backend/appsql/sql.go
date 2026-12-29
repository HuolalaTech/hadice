package appsql

import (
	"fmt"
	"strings"
	"unicode"
)

func AllowReadSQL(sqlText string) error {
	s := strings.TrimSpace(sqlText)
	s = strings.TrimSuffix(s, ";")
	s = strings.TrimSpace(s)
	if s == "" {
		return fmt.Errorf("SQL 不能为空")
	}
	if strings.Contains(s, ";") {
		return fmt.Errorf("一次只能执行一条语句")
	}
	lower := strings.ToLower(s)
	if strings.Contains(lower, "writable_schema") || strings.Contains(lower, "attach ") {
		return fmt.Errorf("这条语句不允许执行")
	}
	if !(strings.HasPrefix(lower, "select") || strings.HasPrefix(lower, "pragma") || strings.HasPrefix(lower, "explain")) {
		return fmt.Errorf("第一期只允许 SELECT 或 PRAGMA")
	}
	return nil
}

func quoteIdent(name string) (string, error) {
	if name == "" {
		return "", fmt.Errorf("表名不能为空")
	}
	for _, r := range name {
		if r == 0 || r == '"' {
			return "", fmt.Errorf("表名不合法")
		}
		if unicode.IsControl(r) {
			return "", fmt.Errorf("表名不合法")
		}
	}
	return `"` + name + `"`, nil
}
