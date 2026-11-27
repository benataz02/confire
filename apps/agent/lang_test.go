package main

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// Service Layer writes its messages in the Login's Language: a call carrying X-Confire-Language
// goes through a session logged in with it, one login per language, and a junk value is b1's own.
func TestB1SessionPerLanguage(t *testing.T) {
	var mu sync.Mutex
	var logins []string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/Login") {
			var b map[string]string
			json.NewDecoder(r.Body).Decode(&b)
			mu.Lock()
			logins = append(logins, b["Language"])
			mu.Unlock()
			http.SetCookie(w, &http.Cookie{Name: "B1SESSION", Value: "x" + b["Language"], Path: "/"})
			w.Write([]byte(`{}`))
			return
		}
		w.Write([]byte(`{"value":[]}`))
	}))
	t.Cleanup(srv.Close)
	a, err := newAgent(&Config{Secret: "s", CompanyDb: "SBODEMO", B1: Service{URL: srv.URL}}, log.New(io.Discard, "", 0))
	if err != nil {
		t.Fatal(err)
	}
	for _, lang := range []string{"23", "", "23", "es-ES"} {
		req := httptest.NewRequest("POST", "/b1/request", strings.NewReader(`{"method":"GET","path":"Items"}`))
		req.Header.Set("Authorization", "Bearer s")
		req.Header.Set("X-Confire-Company", "SBODEMO")
		req.Header.Set("X-Confire-Language", lang)
		rec := httptest.NewRecorder()
		a.routes().ServeHTTP(rec, req)
		if rec.Code != 200 {
			t.Fatalf("%q: %d %s", lang, rec.Code, rec.Body)
		}
	}
	if strings.Join(logins, ",") != "23," {
		t.Fatalf("logins %q, want one Spanish and one default", logins)
	}
}
