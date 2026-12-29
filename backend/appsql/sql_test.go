package appsql

import "testing"

func TestAllowReadSQL(t *testing.T) {
	if err := AllowReadSQL("SELECT id FROM t"); err != nil {
		t.Fatal(err)
	}
	if err := AllowReadSQL("PRAGMA table_info(t)"); err != nil {
		t.Fatal(err)
	}
	if err := AllowReadSQL("DELETE FROM t"); err == nil {
		t.Fatal("expected write sql to fail")
	}
	if err := AllowReadSQL("SELECT 1; DROP TABLE t"); err == nil {
		t.Fatal("expected multi statement to fail")
	}
}

func TestSidecarAndPullGuards(t *testing.T) {
	if !isSidecarName("DB_PUB_IOT-journal") || !isSidecarName("ua.db-wal") {
		t.Fatal("expected sidecar names")
	}
	if isSidecarName("DB_PUB_IOT") {
		t.Fatal("DB_PUB_IOT is a database name")
	}
	if androidPullOK([]byte("cat: databases/ua.db-wal: No such file or directory\n")) {
		t.Fatal("missing wal cat output must be rejected")
	}
	if !androidPullOK([]byte("SQLite format 3\x00xxxx")) {
		t.Fatal("sqlite bytes must be accepted")
	}
}
