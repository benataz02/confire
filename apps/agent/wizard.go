package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/term"
)

// The setup wizard (spec 2026-10-21 §3): the SAP questions, each section tested with a real login
// before it is kept; the pairing code last, so a long SAP section cannot eat its hour; then the
// service and the tunnel. Run again on an installed box, it changes what is there instead.

type wizard struct {
	in     *bufio.Reader
	out    io.Writer
	server string
	path   string
	tty    bool   // stdout is a console: the spinner draws
	color  bool   // …that renders ANSI styles
	spin   []rune // the spinner's frames

	mu    sync.Mutex // the spinner and a test's trace lines share the console
	width int        // columns the spinner has drawn: what a backspace counts, unlike bytes or escape codes
	lines bool       // the busy step has printed a trace line
	start time.Time  // when the busy step began
}

func newWizard(path, server string) *wizard {
	vt := initConsole()
	tty := term.IsTerminal(int(os.Stdout.Fd()))
	w := &wizard{
		in: bufio.NewReader(os.Stdin), out: os.Stdout, server: server, path: path,
		tty: tty, color: vt && tty && os.Getenv("NO_COLOR") == "", spin: []rune(`|/-\`),
	}
	// Braille spins smoother, but conhost's Consolas has no braille glyphs: only where fonts fall
	// back (Windows Terminal, any Unix terminal).
	if w.color && (runtime.GOOS != "windows" || os.Getenv("WT_SESSION") != "") {
		w.spin = []rune("⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏")
	}
	if tty && !vt {
		w.out = legacyConsole{os.Stdout}
	}
	return w
}

// legacyConsole is a console without VT, i.e. before Windows 10 (Server 2012 R2): its raster font has
// none of the wizard's symbols, so they print as ASCII. SAP's own text (ñ, á) goes through as is.
type legacyConsole struct{ io.Writer }

var asciiSymbols = strings.NewReplacer("✓", "OK", "✗", "X", "●", "*", "…", "...", "—", "-")

func (c legacyConsole) Write(p []byte) (int, error) {
	if _, err := asciiSymbols.WriteString(c.Writer, string(p)); err != nil {
		return 0, err
	}
	return len(p), nil
}

func setup(path, server string) error {
	if relaunched, err := ensureAdmin(); err != nil || relaunched {
		return err
	}
	w := newWizard(path, server)
	fmt.Fprintf(w.out, "\n%s  %s %s\n\n", w.sgr("1;30;46", " CONFIRE "), w.bold("agent setup"), w.dim(version))
	if st, err := loadSettings(path); err == nil && isInstalled(path) {
		return w.modify(st)
	}
	st := &Settings{}
	w.add(st)
	return w.finish(st)
}

// add asks a new connection's sections and pairs it: the first install, or one more company or
// Confire workspace on this server.
func (w *wizard) add(st *Settings) *Config {
	cfg := &Config{}
	if len(st.Connections) > 0 { // most often the same Service Layer, another company
		cfg.B1 = Service{URL: st.Connections[0].B1.URL, User: st.Connections[0].B1.User}
	}
	w.b1(cfg, true)
	if w.yes("Beas — configure?", false) {
		cfg.Beas = w.beas(cfg)
	}
	if w.yes("Printing (SAP API Gateway) — configure?", false) {
		cfg.Print = w.print(cfg)
	}
	if w.yes("Direct printing (Crystal, SQL Server) — configure?", false) {
		cfg.Crystal = w.crystal(cfg)
	}
	cfg.Port = agentPort(st)
	w.pair(cfg)
	// Confire retires a workspace's old tunnel when it pairs again: a connection holding it goes.
	st.Connections = slices.DeleteFunc(st.Connections, func(c *Config) bool { return c.Server == cfg.Server && c.Slug == cfg.Slug })
	st.Connections = append(st.Connections, cfg)
	return cfg
}

func uninstallCommand(path string) error {
	if relaunched, err := ensureAdmin(); err != nil || relaunched {
		return err
	}
	return newWizard(path, "").uninstall()
}

// ---- Prompts -----------------------------------------------------------------------------------

// sgr wraps s in an ANSI style, or leaves it plain: on a pipe, under NO_COLOR, or on a console
// without VT processing.
func (w *wizard) sgr(code, s string) string {
	if !w.color || s == "" {
		return s
	}
	return "\x1b[" + code + "m" + s + "\x1b[0m"
}

func (w *wizard) bold(s string) string    { return w.sgr("1", s) }
func (w *wizard) dim(s string) string     { return w.sgr("2", s) }
func (w *wizard) good(s string) string    { return w.sgr("1;32", "✓") + " " + s }
func (w *wizard) bad(s string) string     { return w.sgr("1;31", "✗ "+s) }
func (w *wizard) heading(s string) string { return w.sgr("1;36", "●") + " " + w.bold(s) }

// line reads one answer, dropping first what was typed before the question was on screen: Enter
// pressed while a slow SAP login was still testing stayed queued and answered the next questions
// with their defaults — Beas and printing went by as "N" without being asked.
func (w *wizard) line() string {
	w.flush()
	s, err := w.in.ReadString('\n')
	if err != nil && s == "" {
		fmt.Fprintln(os.Stderr, "\nSetup needs answers, and its input closed.")
		os.Exit(1)
	}
	return strings.TrimRight(s, "\r\n")
}

// flush drops type-ahead on a console. Piped answers (tests, scripts) are left alone.
func (w *wizard) flush() {
	if flushConsoleInput() {
		w.in.Discard(w.in.Buffered())
	}
}

func (w *wizard) ask(label, def string) string {
	if def != "" {
		fmt.Fprintf(w.out, "  %s %s: ", label, w.dim("["+def+"]"))
	} else {
		fmt.Fprintf(w.out, "  %s: ", label)
	}
	if v := strings.TrimSpace(w.line()); v != "" {
		return v
	}
	return def
}

func (w *wizard) must(label, def string) string {
	for {
		if v := w.ask(label, def); v != "" {
			return v
		}
	}
}

func (w *wizard) yes(question string, def bool) bool {
	hint := "y/N"
	if def {
		hint = "Y/n"
	}
	fmt.Fprintf(w.out, "%s %s: ", w.bold(question), w.dim("["+hint+"]"))
	switch strings.ToLower(strings.TrimSpace(w.line())) {
	case "y", "yes", "s", "si", "sí":
		return true
	case "n", "no":
		return false
	}
	return def
}

// password reads without echo on a console. Blank keeps `current`, else takes `fallback` (the B1
// password, offered as "same as SAP B1").
func (w *wizard) password(label, current, fallback string) string {
	hint := ""
	switch {
	case current != "":
		hint = " [unchanged]"
	case fallback != "":
		hint = " [same as SAP B1]"
	}
	fmt.Fprintf(w.out, "  %s%s: ", label, w.dim(hint))
	var v string
	if fd := int(os.Stdin.Fd()); term.IsTerminal(fd) {
		w.flush()
		b, _ := term.ReadPassword(fd)
		fmt.Fprintln(w.out)
		v = string(b)
	} else {
		v = w.line()
	}
	switch {
	case v != "":
		return v
	case current != "":
		return current
	}
	return fallback
}

// busy runs fn behind a spinner and its seconds, erased when fn returns. A SAP login or the
// server's tunnel setup takes long enough that a still window reads as hung — and the Enter
// pressed to wake it answered the next questions. Not on a pipe, where backspaces are just noise.
func (w *wizard) busy(fn func() error) error {
	w.mu.Lock()
	w.start, w.lines = time.Now(), false
	w.mu.Unlock()
	done := make(chan error, 1)
	go func() { done <- fn() }()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for i := 0; ; i++ {
		select {
		case err := <-done:
			w.mu.Lock()
			w.erase()
			if w.lines { // the outcome goes under the trace, on the line it left fresh
				fmt.Fprint(w.out, "  ")
			}
			w.mu.Unlock()
			return err
		case <-tick.C:
			if !w.tty {
				continue
			}
			w.mu.Lock()
			secs := fmt.Sprintf(" %ds", int(time.Since(w.start).Seconds()))
			fmt.Fprint(w.out, strings.Repeat("\b", w.width)+w.sgr("36", string(w.spin[i%len(w.spin)]))+w.dim(secs))
			w.width = 1 + len(secs)
			w.mu.Unlock()
		}
	}
}

func (w *wizard) erase() {
	fmt.Fprint(w.out, strings.Repeat("\b", w.width)+strings.Repeat(" ", w.width)+strings.Repeat("\b", w.width))
	w.width = 0
}

// Write prints a test session's log line under its step, timed from the step's start. The lines
// stay: a run that stops says after which step, and a slow one where it spent the time.
func (w *wizard) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.erase()
	if !w.lines {
		fmt.Fprintln(w.out)
	}
	fmt.Fprintln(w.out, w.dim(fmt.Sprintf("    %5.1fs  %s", time.Since(w.start).Seconds(), strings.TrimSpace(string(p)))))
	w.lines = true
	return len(p), nil
}

func (w *wizard) test(ok string, fn func() error) bool {
	fmt.Fprint(w.out, w.dim("  Testing… "))
	if err := w.busy(fn); err != nil {
		fmt.Fprintf(w.out, "%s\n\n", w.bad(err.Error()))
		return false
	}
	fmt.Fprintf(w.out, "%s\n\n", w.good(ok))
	return true
}

func or(v, def string) string {
	if v != "" {
		return v
	}
	return def
}

// ---- Sections ----------------------------------------------------------------------------------

// testLogin signs in to a service the way the agent will, then gives the licence slot back.
func (w *wizard) testLogin(name string, svc Service, defaultPath, loginPath, logoutPath string, bearer bool, company string) error {
	base, err := svc.base(defaultPath)
	if err != nil {
		return err
	}
	s := newSession(name, base, loginPath, logoutPath, bearer, company, svc.User, svc.Pass, log.New(w, "", 0))
	s.verbose = true
	if _, _, err := s.ensure(); err != nil {
		return err
	}
	s.Logout()
	return nil
}

func (w *wizard) testB1(cfg *Config) error {
	return w.testLogin("SAP B1", cfg.B1, b1BasePath, "Login", "Logout", false, cfg.CompanyDb)
}
func (w *wizard) testBeas(cfg *Config) error {
	return w.testLogin("Beas", *cfg.Beas, "/", "Login", "Logout", true, cfg.CompanyDb)
}
func (w *wizard) testPrint(cfg *Config) error {
	return w.testLogin("API Gateway", Service{URL: cfg.Print.URL, User: cfg.Print.User, Pass: cfg.Print.Pass}, "/", "login", "", false, cfg.CompanyDb)
}

// b1 asks SAP B1's section until a login works. The company is asked here only on a first install:
// afterwards it changes through Change company, which re-tests everything.
func (w *wizard) b1(cfg *Config, askCompany bool) {
	fmt.Fprintln(w.out, w.heading("SAP B1 Service Layer"))
	next := *cfg
	for {
		next.B1.URL = w.must("URL", or(next.B1.URL, "https://localhost:50000"))
		if askCompany {
			next.CompanyDb = w.must("Company database", next.CompanyDb)
		}
		next.B1.User = w.must("User", or(next.B1.User, "manager"))
		next.B1.Pass = w.password("Password", next.B1.Pass, "")
		if w.test("logged in to "+next.CompanyDb, func() error { return w.testB1(&next) }) {
			cfg.B1, cfg.CompanyDb = next.B1, next.CompanyDb
			return
		}
	}
}

func (w *wizard) beas(cfg *Config) *Service {
	fmt.Fprintln(w.out, w.heading("Beas"))
	next := *cfg
	if next.Beas == nil {
		next.Beas = &Service{}
	} else {
		b := *next.Beas
		next.Beas = &b
	}
	s := next.Beas
	for {
		s.URL = w.must("URL, with its path", s.URL)
		s.User = w.must("User", or(s.User, cfg.B1.User))
		s.Pass = w.password("Password", s.Pass, cfg.B1.Pass)
		if w.test("signed in", func() error { return w.testBeas(&next) }) {
			return s
		}
	}
}

func (w *wizard) print(cfg *Config) *Print {
	fmt.Fprintln(w.out, w.heading("Printing (SAP API Gateway)"))
	fmt.Fprintln(w.out, w.dim("  Each document prints with its default layout in SAP Business One."))
	next := *cfg
	p := &Print{}
	if cfg.Print != nil {
		*p = *cfg.Print
	}
	next.Print = p
	host := "localhost"
	if u, err := url.Parse(cfg.B1.URL); err == nil && u.Hostname() != "" {
		host = u.Hostname()
	}
	for {
		p.URL = w.must("URL", or(p.URL, "https://"+host+":60020"))
		p.User = w.must("User", or(p.User, cfg.B1.User))
		p.Pass = w.password("Password", p.Pass, cfg.B1.Pass)
		if w.test("signed in", func() error { return w.testPrint(&next) }) {
			return p
		}
	}
}

// crystal asks for Direct printing's SQL Server login and tests it with confire-print.exe --check:
// the login, the company's layouts (RDOC) and the Crystal runtime. nil when this build cannot run it.
func (w *wizard) crystal(cfg *Config) *Crystal {
	fmt.Fprintln(w.out, w.heading("Direct printing (Crystal, SQL Server)"))
	fmt.Fprintln(w.out, w.dim("  Prints SAP Business One's Crystal layouts on this server, without the API Gateway."))
	fmt.Fprintln(w.out, w.dim("  Needs the Crystal Reports runtime for .NET (64-bit) installed here."))
	exe, err := printExe()
	if err != nil {
		fmt.Fprintf(w.out, "  %s\n\n", w.bad(err.Error()))
		return cfg.Crystal
	}
	next := *cfg
	c := &Crystal{}
	if cfg.Crystal != nil {
		*c = *cfg.Crystal
	}
	next.Crystal = c
	host := "localhost"
	if u, err := url.Parse(cfg.B1.URL); err == nil && u.Hostname() != "" {
		host = u.Hostname()
	}
	for {
		c.Server = w.must("SQL Server", or(c.Server, host))
		c.User = w.must("User", or(c.User, "sa"))
		c.Pass = w.password("Password", c.Pass, "")
		var ready string
		if w.test("SQL Server and Crystal ready", func() (err error) { ready, err = checkCrystal(exe, &next); return err }) {
			fmt.Fprintf(w.out, "%s\n\n", w.dim("  "+ready))
			return c
		}
	}
}

// ---- Pairing -----------------------------------------------------------------------------------

type pairResult struct {
	Slug        string `json:"slug"`
	AgentURL    string `json:"agentUrl"`
	Secret      string `json:"secret"`
	TunnelToken string `json:"tunnelToken"`
}

// redeem trades the code for the agent's secret and tunnel token. The company's name goes along so
// Confire knows which company it reaches; no credential does.
func redeem(server, code string, cfg *Config) (*pairResult, error) {
	body, _ := json.Marshal(map[string]any{"code": code, "port": cfg.Port, "version": version, "companyDb": cfg.CompanyDb})
	c := &http.Client{Timeout: 2 * time.Minute} // the server creates the tunnel meanwhile
	res, err := c.Post(server+"/api/agent/pair", "application/json", bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("cannot reach %s: %v. Pair with another address: setup --server <url>", server, err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if res.StatusCode != http.StatusOK {
		var m struct{ Message string }
		if json.Unmarshal(raw, &m) != nil || m.Message == "" {
			m.Message = fmt.Sprintf("%s answered %d: not Confire. Pair with another address: setup --server <url>", server, res.StatusCode)
		}
		return nil, errors.New(m.Message)
	}
	var p pairResult
	if json.Unmarshal(raw, &p) != nil || p.Secret == "" {
		return nil, fmt.Errorf("%s gave an answer this agent does not understand", server)
	}
	return &p, nil
}

func (w *wizard) pair(cfg *Config) {
	// Pair again goes back to where the connection was paired, unless --server names another.
	server := w.server
	if cfg.Server != "" && server == defaultServer {
		server = cfg.Server
	}
	for {
		fmt.Fprintf(w.out, "%s: ", w.heading("Pairing code from Confire"))
		code := strings.TrimSpace(w.line())
		if code == "" {
			continue
		}
		fmt.Fprint(w.out, w.dim("  Pairing… "))
		var res *pairResult
		err := w.busy(func() (err error) { res, err = redeem(server, code, cfg); return })
		if err != nil {
			fmt.Fprintln(w.out, w.bad(err.Error()))
			continue
		}
		cfg.Secret, cfg.TunnelToken, cfg.Server, cfg.Slug = res.Secret, res.TunnelToken, server, res.Slug
		fmt.Fprintf(w.out, "%s\n\n", w.good("paired with workspace "+w.bold(res.Slug)))
		return
	}
}

// ---- Install and change ------------------------------------------------------------------------

// finish saves the settings and installs (or updates) the service onto them.
func (w *wizard) finish(st *Settings) error {
	return w.commit(st, "Installing service… ", install, st.Connections)
}

// apply saves a change and restarts the service onto it; wait: the connections it changed.
func (w *wizard) apply(st *Settings, wait ...*Config) error {
	return w.commit(st, "Restarting service… ", restart, wait)
}

func (w *wizard) commit(st *Settings, doing string, step func() error, wait []*Config) error {
	if err := saveSettings(w.path, st); err != nil {
		return err
	}
	if !canInstall {
		fmt.Fprintf(w.out, "Saved %s. Nothing to install on this system; (re)start the agent with\n  go run . run --config %s\n", w.path, w.path)
		return nil
	}
	fmt.Fprint(w.out, w.dim(doing))
	if err := w.busy(step); err != nil {
		return err
	}
	fmt.Fprintln(w.out, w.sgr("1;32", "✓"))
	connected := true
	for _, c := range wait {
		connected = w.waitConnected(c) && connected
	}
	if connected && len(wait) > 0 {
		fmt.Fprintf(w.out, "\n%s  Confire now shows this server as connected. You can close this window.\n", w.sgr("1;30;42", " DONE "))
	}
	return nil
}

// waitConnected watches the connection's own /health until cloudflared reports its tunnel ready.
func (w *wizard) waitConnected(cfg *Config) bool {
	fmt.Fprint(w.out, w.dim("Tunnel for "+cfg.label()+"… "))
	err := w.busy(func() error {
		for deadline := time.Now().Add(90 * time.Second); time.Now().Before(deadline); time.Sleep(time.Second) {
			res, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/health", cfg.Port))
			if err != nil {
				continue
			}
			var h struct{ Tunnel *bool }
			json.NewDecoder(res.Body).Decode(&h)
			res.Body.Close()
			if h.Tunnel != nil && *h.Tunnel {
				return nil
			}
		}
		return errors.New("not connected")
	})
	if err != nil {
		fmt.Fprintf(w.out, "%s The service keeps trying; its log is in %s\n", w.sgr("1;33", "! not connected yet."), logDir())
		return false
	}
	fmt.Fprintln(w.out, w.good("connected"))
	return true
}

type option struct {
	label string
	run   func() error
}

// menu lists the options and runs the one chosen; 0 exits.
func (w *wizard) menu(opts []option) error {
	for i, o := range opts {
		fmt.Fprintf(w.out, "  %s %s\n", w.sgr("1;36", strconv.Itoa(i+1)+")"), o.label)
	}
	fmt.Fprintln(w.out, w.dim("  0) Exit"))
	for {
		n, err := strconv.Atoi(w.ask("Choice", "0"))
		if err == nil && n == 0 {
			return nil
		}
		if err == nil && n >= 1 && n <= len(opts) {
			fmt.Fprintln(w.out)
			return opts[n-1].run()
		}
	}
}

func (w *wizard) modify(st *Settings) error {
	fmt.Fprintln(w.out, "This server is paired with Confire.")
	fmt.Fprintln(w.out)
	var opts []option
	for _, c := range st.Connections {
		opts = append(opts, option{"Change " + c.label(), func() error { return w.change(st, c) }})
	}
	opts = append(opts, option{"Add a connection (another company or Confire workspace)", func() error { return w.apply(st, w.add(st)) }})
	if installed := installedVersion(); isNewer(version, installed) {
		opts = append(opts, option{fmt.Sprintf("Update the agent from %s to %s", installed, version), func() error { return w.finish(st) }})
	} else if installed == version && installedDiffers() {
		// Same version, other bytes: a rebuilt dev agent. Never offered for an older version.
		opts = append(opts, option{fmt.Sprintf("Install this build (%s) over the installed one", version), func() error { return w.finish(st) }})
	}
	opts = append(opts, option{"Uninstall", w.uninstall})
	return w.menu(opts)
}

// change is one connection's menu.
func (w *wizard) change(st *Settings, cfg *Config) error {
	fmt.Fprintf(w.out, "%s\n\n", w.bold(cfg.label()))
	return w.menu([]option{
		{"Change company", func() error { return w.changeCompany(st, cfg) }},
		{"Change SAP B1 credentials", func() error { w.b1(cfg, false); return w.apply(st, cfg) }},
		{"Change Beas", func() error {
			if cfg.Beas != nil && !w.yes("Keep Beas?", true) {
				cfg.Beas = nil
			} else {
				cfg.Beas = w.beas(cfg)
			}
			return w.apply(st, cfg)
		}},
		{"Change printing", func() error {
			if cfg.Print != nil && !w.yes("Keep printing?", true) {
				cfg.Print = nil
			} else {
				cfg.Print = w.print(cfg)
			}
			return w.apply(st, cfg)
		}},
		{"Change direct printing", func() error {
			if cfg.Crystal != nil && !w.yes("Keep direct printing?", true) {
				cfg.Crystal = nil
			} else {
				cfg.Crystal = w.crystal(cfg)
			}
			return w.apply(st, cfg)
		}},
		{"Pair again (a new code from Confire)", func() error { w.pair(cfg); return w.apply(st, cfg) }},
		{"Remove this connection", func() error { return w.remove(st, cfg) }},
	})
}

// remove drops one connection; the last one is the whole agent. Confire is not told: it shows the
// workspace as not connected until it is paired again.
func (w *wizard) remove(st *Settings, cfg *Config) error {
	if len(st.Connections) == 1 {
		return w.uninstall()
	}
	if !w.yes("Remove "+cfg.label()+" from this server?", false) {
		return nil
	}
	st.Connections = slices.DeleteFunc(st.Connections, func(c *Config) bool { return c == cfg })
	return w.apply(st)
}

// changeCompany moves every service to another company: each is re-tested there, and only one whose
// credentials fail is asked again. Confire follows by itself on its next call (spec §6.2).
func (w *wizard) changeCompany(st *Settings, cfg *Config) error {
	fmt.Fprintln(w.out, "Portal clients will see the documents of their CardCode in the new company.")
	cfg.CompanyDb = w.must("New company database", "")
	fmt.Fprintln(w.out)
	if !w.test("SAP B1 logged in to "+cfg.CompanyDb, func() error { return w.testB1(cfg) }) {
		w.b1(cfg, false)
	}
	if cfg.Beas != nil && !w.test("Beas signed in", func() error { return w.testBeas(cfg) }) {
		cfg.Beas = w.beas(cfg)
	}
	if cfg.Print != nil && !w.test("API Gateway signed in", func() error { return w.testPrint(cfg) }) {
		cfg.Print = w.print(cfg)
	}
	if cfg.Crystal != nil {
		if exe, err := printExe(); err == nil && !w.test("Direct printing ready in "+cfg.CompanyDb, func() error { _, err := checkCrystal(exe, cfg); return err }) {
			cfg.Crystal = w.crystal(cfg)
		}
	}
	return w.apply(st, cfg)
}

func (w *wizard) uninstall() error {
	if !w.yes("Remove the Confire agent, its service and all its connections from this server?", false) {
		return nil
	}
	if err := uninstallAll(w.path); err != nil {
		return err
	}
	fmt.Fprintln(w.out, w.good("Removed.")+" To connect SAP again, download the agent from Confire and pair it.")
	return nil
}
