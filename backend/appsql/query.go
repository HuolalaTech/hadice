package appsql

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	_ "modernc.org/sqlite"
)

type TableInfo struct {
	Name string `json:"name"`
}

type QueryResult struct {
	Columns []string   `json:"columns"`
	Rows    [][]string `json:"rows"`
}

func ListTables(dbPath string) ([]TableInfo, error) {
	db, err := openRO(dbPath)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	rows, err := db.Query(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
	if err != nil {
		return nil, wrapOpenErr(err)
	}
	defer rows.Close()
	var out []TableInfo
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		out = append(out, TableInfo{Name: name})
	}
	return out, rows.Err()
}

func QueryTable(dbPath, table string, limit int) (*QueryResult, error) {
	ident, err := quoteIdent(table)
	if err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	return Query(dbPath, fmt.Sprintf("SELECT * FROM %s LIMIT %d", ident, limit))
}

func Query(dbPath, sqlText string) (*QueryResult, error) {
	if err := AllowReadSQL(sqlText); err != nil {
		return nil, err
	}
	db, err := openRO(dbPath)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	rows, err := db.Query(sqlText)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	result := &QueryResult{Columns: cols, Rows: [][]string{}}
	for rows.Next() {
		raw := make([]interface{}, len(cols))
		ptrs := make([]interface{}, len(cols))
		for i := range raw {
			ptrs[i] = &raw[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		line := make([]string, len(cols))
		for i, v := range raw {
			line[i] = stringify(v)
		}
		result.Rows = append(result.Rows, line)
		if len(result.Rows) >= 500 {
			break
		}
	}
	return result, rows.Err()
}

func openRO(dbPath string) (*sql.DB, error) {
	if dbPath == "" {
		return nil, fmt.Errorf("未选择数据库")
	}
	if _, err := os.Stat(dbPath); err != nil {
		return nil, fmt.Errorf("数据库快照不存在，请重新拉取")
	}
	if !sqliteHeaderOK(dbPath) {
		return nil, fmt.Errorf("已加密或不是 SQLite 文件，无法打开")
	}
	abs, err := filepath.Abs(dbPath)
	if err != nil {
		abs = dbPath
	}
	dsn := "file:" + filepath.ToSlash(abs) + "?mode=ro&_query_only=1"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, wrapOpenErr(err)
	}
	return db, nil
}

func sqliteHeaderOK(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	head := make([]byte, 16)
	n, _ := f.Read(head)
	return n >= 16 && string(head[:15]) == "SQLite format 3"
}

func wrapOpenErr(err error) error {
	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "encrypted") || strings.Contains(msg, "file is not a database") || strings.Contains(msg, "not a database") {
		return fmt.Errorf("已加密或不是 SQLite 文件，无法打开")
	}
	return err
}

func stringify(v interface{}) string {
	if v == nil {
		return ""
	}
	switch t := v.(type) {
	case []byte:
		return string(t)
	case string:
		return t
	default:
		return fmt.Sprint(t)
	}
}
