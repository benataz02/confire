package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// One service, several connections: each answers on its own port for its own company.
func TestServeAll(t *testing.T) {
	st := &Settings{}
	for _, db := range []string{"PROD", "TEST"} {
		st.Connections = append(st.Connections, &Config{Port: agentPort(st), Secret: "s", CompanyDb: db, B1: Service{URL: "http://127.0.0.1:1"}})
	}
	if st.Connections[0].Port == st.Connections[1].Port {
		t.Fatal("two connections on one port")
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- serveAll(ctx, st, log.New(io.Discard, "", 0), "") }()
	for _, c := range st.Connections {
		var h struct{ CompanyDb string }
		for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(50 * time.Millisecond) {
			res, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/health", c.Port))
			if err == nil {
				json.NewDecoder(res.Body).Decode(&h)
				res.Body.Close()
				break
			}
			if time.Now().After(deadline) {
				t.Fatal(err)
			}
		}
		if h.CompanyDb != c.CompanyDb {
			t.Errorf("port %d serves %q, want %q", c.Port, h.CompanyDb, c.CompanyDb)
		}
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestLoadSettingsRefuses(t *testing.T) {
	conn := `{"port":4000,"secret":"s","companyDb":"PROD","b1":{"url":"http://sap"}}`
	for body, want := range map[string]string{
		`{"port":4000,"secret":"s","companyDb":"PROD","b1":{"url":"http://sap"}}`: "no \"connections\"",
		`{"connections":[` + conn + `,` + conn + `]}`:                             "another connection's",
		`{"connections":[{"port":4000,"companyDb":"PROD","b1":{"url":"x"}}]}`:     "no \"secret\"",
	} {
		path := filepath.Join(t.TempDir(), "agent.json")
		os.WriteFile(path, []byte(body), 0o600)
		if _, err := loadSettings(path); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: got %v, want %q", body, err, want)
		}
	}
}
