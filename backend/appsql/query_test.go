package appsql

import (
	"database/sql"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

func TestQueryLocalDB(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "DB_PUB_IOT")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE draft_order (id INTEGER, title TEXT); INSERT INTO draft_order VALUES (1, '望京');`); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()

	tables, err := ListTables(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(tables) != 1 || tables[0].Name != "draft_order" {
		t.Fatalf("tables=%v", tables)
	}
	got, err := QueryTable(path, "draft_order", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Rows) != 1 || got.Rows[0][1] != "望京" {
		t.Fatalf("rows=%v", got.Rows)
	}
	if _, err := Query(path, "DELETE FROM draft_order"); err == nil {
		t.Fatal("expected delete to fail")
	}
}
