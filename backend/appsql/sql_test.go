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

func TestHarmonyDBCandidate(t *testing.T) {
	keep := []string{
		"data/storage/el2/database/rdb/gtc3.db",
		"data/storage/el2/database/rdb/cn.huolala.map.engine",
		"data/storage/el2/database/entry/rdb/sensors_data_batch_send_data",
		"data/storage/el2/base/haps/entry/files/u1/im.db",
	}
	for _, p := range keep {
		if !isHarmonyDBCandidate(p) {
			t.Fatalf("expected keep %s", p)
		}
	}
	skip := []string{
		"data/storage/el2/base/cache/web/Cache/Cache_Data/1ba50c6331e1d574_0",
		"data/storage/el2/base/cache/web/rdb/nweb_stats.db",
		"data/storage/el2/database/rdb/gtc3.db-wal",
		"data/storage/el2/database/rdb/gtc3.db-dwr",
		"data/storage/el2/database/key/database.key_lock",
		"find: 'data/storage/el2/base/..': Permission denied",
	}
	for _, p := range skip {
		if isHarmonyDBCandidate(p) {
			t.Fatalf("expected skip %s", p)
		}
	}
	if harmonyLocalName("data/storage/el2/database/rdb/gtc3.db") != "database_rdb_gtc3.db" {
		t.Fatal("local name must keep path uniqueness")
	}
	got := filterHarmonyDBPaths([]string{
		"data/storage/el2/base/haps/a/im.db",
		"data/storage/el2/base/haps/b/im.db",
		"data/storage/el2/base/cache/web/Cache/Cache_Data/x_0",
	})
	if len(got) != 2 {
		t.Fatalf("same basename must both survive, got %v", got)
	}
}

func TestStopPull(t *testing.T) {
	pullStop.Store(false)
	if err := pullStopped(); err != nil {
		t.Fatal(err)
	}
	StopPull()
	if err := pullStopped(); err == nil {
		t.Fatal("expected stop error")
	}
	pullStop.Store(false)
}
