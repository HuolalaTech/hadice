package backend

import (
	"os"

	"Hadice/backend/appsql"
	"Hadice/backend/cacheextract"
)

func (a *App) ListAppSqlApps(deviceId string, platform string) ([]cacheextract.App, error) {
	return appsql.ListApps(deviceId, platform)
}

func (a *App) PullAppSqlSnapshot(deviceId string, platform string, packageName string) (*appsql.Snapshot, error) {
	return appsql.PullSnapshot(deviceId, platform, packageName)
}

func (a *App) StopAppSqlPull() {
	appsql.StopPull()
}

func (a *App) ListAppSqlTables(dbPath string) ([]appsql.TableInfo, error) {
	return appsql.ListTables(dbPath)
}

func (a *App) QueryAppSqlTable(dbPath string, table string, limit int) (*appsql.QueryResult, error) {
	return appsql.QueryTable(dbPath, table, limit)
}

func (a *App) QueryAppSql(dbPath string, sqlText string) (*appsql.QueryResult, error) {
	return appsql.Query(dbPath, sqlText)
}

func (a *App) ClearAppSqlSnapshot(dir string) error {
	if dir == "" {
		return nil
	}
	return os.RemoveAll(dir)
}
