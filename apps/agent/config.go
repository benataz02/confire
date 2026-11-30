package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// Settings is agent.json: written by the wizard (by hand in dev), read once at start. A hand edit —
// another company, another password — takes effect on the next service restart. SAP credentials
// live here and nowhere else: pairing sends Confire the company's name, never a password.
// ponytail: plain JSON behind an Administrators/SYSTEM-only ACL; DPAPI if a customer asks.
type Settings struct {
	// Connections: one per pairing — production, a test company, a dev server — each with its own
	// port, secret and tunnel, all served by the one service.
	Connections []*Config `json:"connections"`
}

// Config is one connection: a SAP company paired with one Confire workspace.
type Config struct {
	Port        int    `json:"port"`
	Secret      string `json:"secret"`
	TunnelToken string `json:"tunnelToken,omitempty"`
	// Server and Slug are where it is paired: Pair again goes back to Server; Slug names it.
	Server string `json:"server,omitempty"`
	Slug   string `json:"slug,omitempty"`
	// CompanyDb is one field for all three services, so printing can never render a document of
	// another company than B1 reads.
	CompanyDb string   `json:"companyDb"`
	B1        Service  `json:"b1"`
	Beas      *Service `json:"beas,omitempty"`
	Print     *Print   `json:"print,omitempty"`
	Crystal   *Crystal `json:"crystal,omitempty"`
}

// Service is a Service Layer: B1's (a session cookie), or Beas' (its session id as a bearer token).
type Service struct {
	URL string `json:"url"`
	// BasePath under URL: B1's /b1s/v2/ when empty; the wizard writes Beas' whole URL instead.
	BasePath string `json:"basePath,omitempty"`
	User     string `json:"user"`
	Pass     string `json:"pass"`
}

// Print is the SAP B1 API Gateway's Reporting Service. It holds no layouts: Confire sends the
// document's default one with each print (print spec §5.1), and an old agent.json's `layouts` key is
// skipped on load like any unknown key.
type Print struct {
	URL  string `json:"url"`
	User string `json:"user"`
	Pass string `json:"pass"`
}

// Crystal is Direct printing (print spec §5.2): the SQL Server login confire-print.exe reads the
// layouts and the documents with. The database is always CompanyDb.
type Crystal struct {
	Server string `json:"server"`
	User   string `json:"user"`
	Pass   string `json:"pass"`
}

const b1BasePath = "/b1s/v2/"

func loadSettings(path string) (*Settings, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var st Settings
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if len(st.Connections) == 0 {
		return nil, fmt.Errorf("%s: no \"connections\" — pair this agent (confire-agent setup)", path)
	}
	ports := map[int]bool{}
	for i, c := range st.Connections {
		at := fmt.Sprintf("%s: connection %d", path, i+1)
		switch {
		case c.Port == 0:
			return nil, fmt.Errorf("%s: no \"port\"", at)
		case ports[c.Port]:
			return nil, fmt.Errorf("%s: port %d is another connection's", at, c.Port)
		case c.Secret == "":
			return nil, fmt.Errorf("%s: no \"secret\" — pair it again (confire-agent setup)", at)
		case c.CompanyDb == "":
			return nil, fmt.Errorf("%s: no \"companyDb\"", at)
		case c.B1.URL == "":
			return nil, fmt.Errorf("%s: no \"b1\".\"url\"", at)
		}
		ports[c.Port] = true
	}
	return &st, nil
}

// label names a connection in the wizard and the log.
func (c *Config) label() string {
	if c.Slug == "" {
		return c.CompanyDb
	}
	return c.Slug + " (" + c.CompanyDb + ")"
}

// saveSettings replaces the file in one rename, so a crash mid-write never leaves half a config.
func saveSettings(path string, st *Settings) error {
	if err := prepareConfigDir(filepath.Dir(path)); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// base is the service's root URL, ending in "/": every request path resolves under it.
func (s Service) base(defaultPath string) (*url.URL, error) {
	p := s.BasePath
	if p == "" {
		p = defaultPath
	}
	raw := strings.TrimRight(s.URL, "/") + "/" + strings.Trim(p, "/")
	if !strings.HasSuffix(raw, "/") {
		raw += "/"
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("not an http(s) URL: %q", s.URL)
	}
	return u, nil
}
