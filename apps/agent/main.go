// The Confire agent: one exe on the customer's SAP server. It holds the SAP sessions, forwards an
// allowlist of Service Layer calls for Confire, prints through the API Gateway, and keeps a
// Cloudflare tunnel up so Confire can reach it — and it installs itself (spec 2026-10-21). One
// service serves every connection on the box (a company paired with a Confire workspace), each with
// its own port and tunnel: production, a test company, a dev server.
//
//	confire-agent [setup]      the wizard: first install, or change an installed one
//	confire-agent run          the server in the foreground, no service (dev)
//	confire-agent uninstall    stop and remove the service, its files and its config
//	confire-agent version
//
// Started by the Service Control Manager it runs as the Windows service, with a cloudflared per
// connection as its children. Windows-only code lives in *_windows.go, so Linux (B1 on HANA) is an
// addition, not a restructure; `run` and `setup` already work on a Linux dev box.
package main

import (
	"bytes"
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
)

// version is set by CI (-ldflags "-X main.version=YYYY.MM.DD.<run>"): orderable, so "newer" means
// something. A local build says dev.
var version = "dev"

// stamp is where the Confire server that hands out this exe writes its own URL over the padding, as it
// serves the download (agent-pairing.ts stampServer): the VM's exe pairs with production, a dev
// server's with dev, and the same bytes otherwise. One constant, so it is one run in the binary.
// ponytail: patching the bytes voids an Authenticode signature; sign at download time if we ever sign.
var stamp = stampMarker + "                                                                                                                                                                                                                                                                "

const stampMarker = "CONFIRE-SERVER-STAMP:"

// defaultServer is the server to pair with: the stamped one, else production (a local build).
// `setup --server <url>` pairs with another, as one more connection.
var defaultServer = or(strings.TrimSpace(strings.TrimPrefix(stamp, stampMarker)), "https://app.confire.ai")

func main() {
	if isWindowsService() {
		runService()
		return
	}
	cmd, args := "setup", os.Args[1:]
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		cmd, args = args[0], args[1:]
	}
	fs := flag.NewFlagSet("confire-agent "+cmd, flag.ExitOnError)
	config := fs.String("config", defaultConfigPath(), "path of agent.json")
	server := fs.String("server", defaultServer, "the Confire server to pair with (default: the one this exe was downloaded from)")
	fs.Parse(args)

	var err error
	switch cmd {
	case "setup":
		err = setup(*config, strings.TrimRight(*server, "/"))
	case "run":
		err = runForeground(*config)
	case "uninstall":
		err = uninstallCommand(*config)
	case "version":
		fmt.Println(version)
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q: setup, run, uninstall or version\n", cmd)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "Error:", err)
	}
	if cmd == "setup" || cmd == "uninstall" {
		pause()
	}
	if err != nil {
		os.Exit(1)
	}
}

// runForeground is `run`: every connection, logging to the console, until Ctrl-C. No tunnels —
// in dev Confire reaches it on localhost.
func runForeground(path string) error {
	st, err := loadSettings(path)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return serveAll(ctx, st, log.New(os.Stderr, "", log.LstdFlags), "")
}

// isNewer: a is a later build than b. Versions are YYYY.MM.DD.<run>; dev is never older or newer.
func isNewer(a, b string) bool {
	parse := func(v string) []int {
		var out []int
		for _, p := range strings.Split(v, ".") {
			n, err := strconv.Atoi(p)
			if err != nil {
				return nil
			}
			out = append(out, n)
		}
		return out
	}
	x, y := parse(a), parse(b)
	if x == nil || y == nil {
		return false
	}
	for i := 0; i < max(len(x), len(y)); i++ {
		var p, q int
		if i < len(x) {
			p = x[i]
		}
		if i < len(y) {
			q = y[i]
		}
		if p != q {
			return p > q
		}
	}
	return false
}

// sameFile: both exist and hold the same bytes. Every dev build is version "dev", so isNewer cannot
// tell a new dev exe from the installed one; this can.
func sameFile(a, b string) bool {
	x, err := os.ReadFile(a)
	if err != nil {
		return false
	}
	y, err := os.ReadFile(b)
	return err == nil && bytes.Equal(x, y)
}
