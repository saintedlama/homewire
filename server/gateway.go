package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	DefaultPort      = 7420
	DefaultLookupURL = "https://lookup.homematic.com:48335/getHost"
	maxBodyBytes     = 2 << 20 // 2 MiB
)

var (
	sgtinRe        = regexp.MustCompile(`^[0-9A-F]{24}$`)
	endpointRe     = regexp.MustCompile(`^[a-zA-Z0-9/_-]+$`)
	homematicHostR = regexp.MustCompile(`(?i)^[a-z0-9-]+\.homematic\.com$`)
)

var allowedMethods = map[string]bool{
	http.MethodGet:    true,
	http.MethodPost:   true,
	http.MethodPut:    true,
	http.MethodDelete: true,
	http.MethodHead:   true,
}

var allowedRestPorts = map[string]bool{
	"":     true,
	"443":  true,
	"6969": true,
}

var forwardedHeaders = [][2]string{
	{"Content-Type", "content-type"},
	{"Accept", "accept"},
	{"VERSION", "VERSION"},
	{"CLIENTAUTH", "CLIENTAUTH"},
	{"ACCESSPOINT-ID", "ACCESSPOINT-ID"},
	{"AUTHTOKEN", "AUTHTOKEN"},
	{"PIN", "PIN"},
}

type Doer interface {
	Do(req *http.Request) (*http.Response, error)
}

type Options struct {
	Quiet               bool
	Logger              *log.Logger
	HTTPClient          Doer
	LookupURL           string
	IsAllowedRestOrigin func(u *url.URL) bool
	CORSOrigins         []string
	FrontendPort        string
	DevURL              string
	StaticDir           string
	StaticFS            fs.FS
}

type StartOptions struct {
	Host       string
	Port       int
	AppOptions Options
}

type RunningServer struct {
	Server *http.Server
	Host   string
	Port   int
	URL    string
	errCh  chan error
}

func (s *RunningServer) Err() <-chan error {
	return s.errCh
}

func (s *RunningServer) Close(ctx context.Context) error {
	return s.Server.Shutdown(ctx)
}

func IsDefaultAllowedRestOrigin(u *url.URL) bool {
	if u == nil || u.Scheme != "https" {
		return false
	}
	if !allowedRestPorts[u.Port()] {
		return false
	}
	return homematicHostR.MatchString(u.Hostname())
}

func maskSgtin(sgtin string) string {
	if len(sgtin) <= 8 {
		if sgtin == "" {
			return "none"
		}
		return sgtin
	}
	return sgtin[:4] + "••••" + sgtin[len(sgtin)-4:]
}

func sendProxyError(w http.ResponseWriter, statusCode int, detail string) {
	w.Header().Set("X-Hmip-Proxy-Error", "1")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(statusCode)
	_ = json.NewEncoder(w).Encode(map[string]string{"detail": detail})
}

func buildLookupCharacteristicsBody(accessPointID string) []byte {
	payload := map[string]any{
		"clientCharacteristics": map[string]string{
			"apiVersion":            "10",
			"applicationIdentifier": "homematicip-python",
			"applicationVersion":    "1.0",
			"deviceManufacturer":    "none",
			"deviceType":            "Computer",
			"language":              "en_US",
			"osType":                "Browser",
			"osVersion":             "1.0",
		},
		"id": accessPointID,
	}
	b, _ := json.Marshal(payload)
	return b
}

func resolveDefaultStaticFS() (fs.FS, string) {
	candidates := []string{
		filepath.Join("frontend", "dist"),
		filepath.Join("..", "frontend", "dist"),
	}
	for _, dir := range candidates {
		abs, err := filepath.Abs(dir)
		if err != nil {
			continue
		}
		if _, err := os.Stat(filepath.Join(abs, "index.html")); err == nil {
			return os.DirFS(abs), abs
		}
	}
	return nil, ""
}

func NewHandler(opts Options) http.Handler {
	startedAt := time.Now()
	quiet := opts.Quiet
	logger := opts.Logger
	if logger == nil {
		logger = log.Default()
	}
	logInfo := func(format string, args ...any) {
		if !quiet {
			logger.Printf(format, args...)
		}
	}
	logErr := func(format string, args ...any) {
		if !quiet {
			logger.Printf(format, args...)
		}
	}

	httpClient := opts.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{
			Timeout: 30 * time.Second,
		}
	}

	lookupURL := strings.TrimSpace(opts.LookupURL)
	if lookupURL == "" {
		lookupURL = DefaultLookupURL
	}

	isAllowedOrigin := opts.IsAllowedRestOrigin
	if isAllowedOrigin == nil {
		isAllowedOrigin = IsDefaultAllowedRestOrigin
	}

	frontendPort := strings.TrimSpace(opts.FrontendPort)
	allowedOrigins := make(map[string]bool)
	if opts.CORSOrigins != nil {
		for _, o := range opts.CORSOrigins {
			allowedOrigins[o] = true
		}
	} else {
		allowedOrigins["http://localhost:5173"] = true
		allowedOrigins["http://127.0.0.1:5173"] = true
		if frontendPort != "" && frontendPort != "5173" {
			allowedOrigins["http://localhost:"+frontendPort] = true
			allowedOrigins["http://127.0.0.1:"+frontendPort] = true
		}
	}

	var cacheMu sync.RWMutex
	restOriginCache := make(map[string]string)

	validateAndCacheOrigin := func(sgtin, rawURL string) string {
		parsed, err := url.Parse(strings.TrimSpace(rawURL))
		if err != nil || !isAllowedOrigin(parsed) {
			return ""
		}
		origin := parsed.Scheme + "://" + parsed.Host
		if sgtinRe.MatchString(sgtin) {
			cacheMu.Lock()
			restOriginCache[sgtin] = origin
			cacheMu.Unlock()
		}
		return origin
	}

	evictCachedOrigin := func(sgtin string) {
		if sgtin == "" {
			return
		}
		cacheMu.Lock()
		delete(restOriginCache, sgtin)
		cacheMu.Unlock()
	}

	resolveRestOrigin := func(ctx context.Context, sgtin string, reqHeaders map[string]string) (origin string, passthrough *http.Response, passthroughBody []byte, proxyStatus int, proxyErr string) {
		cacheMu.RLock()
		cached, ok := restOriginCache[sgtin]
		cacheMu.RUnlock()
		if ok && cached != "" {
			return cached, nil, nil, 0, ""
		}

		clientAuth := reqHeaders["CLIENTAUTH"]
		if clientAuth == "" {
			return "", nil, nil, http.StatusBadRequest, "Missing CLIENTAUTH header needed to resolve Homematic IP host."
		}

		reqBody := buildLookupCharacteristicsBody(sgtin)
		lookupReq, err := http.NewRequestWithContext(ctx, http.MethodPost, lookupURL, bytes.NewReader(reqBody))
		if err != nil {
			return "", nil, nil, http.StatusBadGateway, fmt.Sprintf("Homematic IP host lookup request failed: %v", err)
		}
		version := reqHeaders["VERSION"]
		if version == "" {
			version = "12"
		}
		lookupReq.Header.Set("Content-Type", "application/json")
		lookupReq.Header.Set("Accept", "application/json")
		lookupReq.Header.Set("VERSION", version)
		lookupReq.Header.Set("CLIENTAUTH", clientAuth)
		lookupReq.Header.Set("ACCESSPOINT-ID", sgtin)

		resp, err := httpClient.Do(lookupReq)
		if err != nil {
			return "", nil, nil, http.StatusBadGateway, fmt.Sprintf("Homematic IP host lookup failed: %v", err)
		}
		defer resp.Body.Close()

		respBytes, err := io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
		if err != nil {
			return "", nil, nil, http.StatusBadGateway, fmt.Sprintf("Homematic IP host lookup read failed: %v", err)
		}

		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return "", resp, respBytes, 0, ""
		}

		var parsed struct {
			URLRest string `json:"urlREST"`
		}
		_ = json.Unmarshal(respBytes, &parsed)

		resolved := validateAndCacheOrigin(sgtin, parsed.URLRest)
		if resolved == "" {
			return "", nil, nil, http.StatusBadGateway, "Homematic IP lookup returned a missing or disallowed REST host."
		}

		logInfo("[hmip-gateway] Resolved host %s for %s", resolved, maskSgtin(sgtin))
		return resolved, nil, nil, 0, ""
	}

	withCORS := func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			w.Header().Add("Vary", "Origin")
			if origin != "" && allowedOrigins[origin] {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Access-Control-Allow-Credentials", "true")
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, HEAD, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Accept, VERSION, CLIENTAUTH, ACCESSPOINT-ID, AUTHTOKEN, PIN")
				w.Header().Set("Access-Control-Expose-Headers", "Retry-After, X-Hmip-Proxy-Error")
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next(w, r)
		}
	}

	handleHealth := withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":             true,
			"mode":           "hmip-host-gateway",
			"uptime_seconds": int(time.Since(startedAt).Round(time.Second).Seconds()),
			"go":             runtime.Version(),
		})
	})

	handleMissingEndpoint := withCORS(func(w http.ResponseWriter, _ *http.Request) {
		sendProxyError(w, http.StatusBadRequest, "Missing Homematic IP API endpoint.")
	})

	handleGateway := withCORS(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		method := strings.ToUpper(r.Method)
		if !allowedMethods[method] {
			sendProxyError(w, http.StatusBadRequest, fmt.Sprintf("Unsupported HTTP method '%s'.", method))
			return
		}

		endpoint := strings.TrimPrefix(r.URL.Path, "/api/hmip/")
		endpoint = strings.TrimPrefix(endpoint, "/")
		if endpoint == "" || !endpointRe.MatchString(endpoint) || strings.Contains(endpoint, "..") || strings.Contains(r.URL.RawPath, "..") {
			sendProxyError(w, http.StatusBadRequest, "Invalid Homematic IP API endpoint.")
			return
		}

		var bodyBytes []byte
		if r.Body != nil {
			raw, err := io.ReadAll(io.LimitReader(r.Body, maxBodyBytes+1))
			if err != nil {
				sendProxyError(w, http.StatusBadRequest, fmt.Sprintf("Failed to read request body: %v", err))
				return
			}
			if len(raw) > maxBodyBytes {
				sendProxyError(w, http.StatusRequestEntityTooLarge, "Request body exceeds 2 MiB limit.")
				return
			}
			bodyBytes = raw
		}

		fwdHeaders := make(map[string]string)
		for _, pair := range forwardedHeaders {
			if val := r.Header.Get(pair[0]); val != "" {
				fwdHeaders[pair[1]] = val
			}
		}

		sgtin := strings.ToUpper(strings.TrimSpace(fwdHeaders["ACCESSPOINT-ID"]))
		var targetURL string

		if endpoint == "getHost" {
			targetURL = lookupURL
		} else {
			if !sgtinRe.MatchString(sgtin) {
				sendProxyError(w, http.StatusBadRequest, "Missing or invalid ACCESSPOINT-ID header (expected 24 hex characters).")
				return
			}

			origin, passthrough, passthroughBody, proxyStatus, proxyErr := resolveRestOrigin(r.Context(), sgtin, fwdHeaders)
			if proxyErr != "" {
				sendProxyError(w, proxyStatus, proxyErr)
				return
			}
			if passthrough != nil {
				if ct := passthrough.Header.Get("Content-Type"); ct != "" {
					w.Header().Set("Content-Type", ct)
				}
				if ra := passthrough.Header.Get("Retry-After"); ra != "" {
					w.Header().Set("Retry-After", ra)
				}
				w.WriteHeader(passthrough.StatusCode)
				_, _ = w.Write(passthroughBody)
				return
			}
			targetURL = origin + "/hmip/" + endpoint
		}

		var reqBodyReader io.Reader
		if len(bodyBytes) > 0 {
			reqBodyReader = bytes.NewReader(bodyBytes)
		}

		upReq, err := http.NewRequestWithContext(r.Context(), method, targetURL, reqBodyReader)
		if err != nil {
			sendProxyError(w, http.StatusBadGateway, fmt.Sprintf("Failed to construct upstream request: %v", err))
			return
		}
		for k, v := range fwdHeaders {
			upReq.Header.Set(k, v)
		}

		upResp, err := httpClient.Do(upReq)
		if err != nil {
			if endpoint != "getHost" {
				evictCachedOrigin(sgtin)
			}
			logErr("[hmip-gateway:error] %s %s (%s) -> %v", method, targetURL, maskSgtin(sgtin), err)
			sendProxyError(w, http.StatusBadGateway, fmt.Sprintf("Upstream Homematic IP request failed: %v", err))
			return
		}
		defer upResp.Body.Close()

		respBytes, err := io.ReadAll(upResp.Body)
		if err != nil {
			if endpoint != "getHost" {
				evictCachedOrigin(sgtin)
			}
			sendProxyError(w, http.StatusBadGateway, fmt.Sprintf("Failed reading upstream response: %v", err))
			return
		}

		if endpoint == "getHost" && upResp.StatusCode >= 200 && upResp.StatusCode < 300 && len(respBytes) > 0 {
			var parsed struct {
				URLRest string `json:"urlREST"`
			}
			if json.Unmarshal(respBytes, &parsed) == nil && parsed.URLRest != "" && sgtinRe.MatchString(sgtin) {
				validateAndCacheOrigin(sgtin, parsed.URLRest)
			}
		}

		if upResp.StatusCode >= 500 && endpoint != "getHost" {
			evictCachedOrigin(sgtin)
		}

		parsedTarget, _ := url.Parse(targetURL)
		if parsedTarget != nil {
			logInfo("[hmip-gateway] %s %s://%s%s (%s) -> %d (%dms)",
				method, parsedTarget.Scheme, parsedTarget.Host, parsedTarget.Path, maskSgtin(sgtin),
				upResp.StatusCode, time.Since(start).Milliseconds())
		}

		if ct := upResp.Header.Get("Content-Type"); ct != "" {
			w.Header().Set("Content-Type", ct)
		}
		if ra := upResp.Header.Get("Retry-After"); ra != "" {
			w.Header().Set("Retry-After", ra)
		}
		w.WriteHeader(upResp.StatusCode)
		_, _ = w.Write(respBytes)
	})

	devURL := strings.TrimSpace(opts.DevURL)
	if devURL == "" && frontendPort != "" {
		devURL = "http://localhost:" + frontendPort
	}
	devURL = strings.TrimRight(devURL, "/")

	var staticFS fs.FS
	var staticLabel string
	if devURL != "" {
		logInfo("[server] Interactive dev mode — UI served at %s (embedded bundle not required)", devURL)
	} else {
		if opts.StaticFS != nil {
			if _, err := fs.Stat(opts.StaticFS, "index.html"); err == nil {
				staticFS = opts.StaticFS
				staticLabel = "embedded frontend bundle"
			}
		}
		if staticFS == nil && strings.TrimSpace(opts.StaticDir) != "" {
			abs, err := filepath.Abs(strings.TrimSpace(opts.StaticDir))
			if err == nil {
				if _, statErr := os.Stat(filepath.Join(abs, "index.html")); statErr == nil {
					staticFS = os.DirFS(abs)
					staticLabel = abs
				}
			}
		} else if staticFS == nil && opts.StaticDir == "" {
			staticFS, staticLabel = resolveDefaultStaticFS()
		}

		if staticFS != nil {
			logInfo("[server] Frontend bundle ready (%s)", staticLabel)
		} else {
			logInfo(`[server] Warning: Frontend bundle not found (run "pnpm run build" or "pnpm run dev").`)
		}
	}

	var fileServer http.Handler
	if staticFS != nil {
		fileServer = http.FileServer(http.FS(staticFS))
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path

		switch {
		case p == "/api/health":
			handleHealth(w, r)
			return
		case p == "/api/hmip" || p == "/api/hmip/":
			handleMissingEndpoint(w, r)
			return
		case strings.HasPrefix(p, "/api/hmip/"):
			handleGateway(w, r)
			return
		case strings.HasPrefix(p, "/api/") || p == "/api":
			http.NotFound(w, r)
			return
		}

		if devURL != "" {
			http.Redirect(w, r, devURL+r.URL.RequestURI(), http.StatusFound)
			return
		}

		if staticFS == nil {
			http.NotFound(w, r)
			return
		}

		cleanPath := strings.TrimPrefix(p, "/")
		if cleanPath == "" {
			cleanPath = "index.html"
		}
		if info, err := fs.Stat(staticFS, cleanPath); err == nil && !info.IsDir() {
			fileServer.ServeHTTP(w, r)
			return
		}

		indexBytes, err := fs.ReadFile(staticFS, "index.html")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(indexBytes)
	})
}

func Start(opts StartOptions) (*RunningServer, error) {
	host := opts.Host
	if strings.TrimSpace(host) == "" {
		return nil, fmt.Errorf("invalid host %q", host)
	}
	port := opts.Port
	if port < 0 || port > 65535 {
		return nil, fmt.Errorf("invalid port %d: expected an integer between 0 and 65535", port)
	}

	quiet := opts.AppOptions.Quiet
	logger := opts.AppOptions.Logger
	if logger == nil {
		logger = log.Default()
	}
	if !quiet {
		logger.Printf("[server] Starting Homewire Homematic gateway (%s)...", runtime.Version())
	}

	handler := NewHandler(opts.AppOptions)
	ln, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		var opErr *net.OpError
		if errors.As(err, &opErr) {
			msg := strings.ToLower(err.Error())
			if strings.Contains(msg, "address already in use") || strings.Contains(msg, "only one usage of each socket address") {
				return nil, fmt.Errorf("port %d on %s is already in use (EADDRINUSE): %w", port, host, err)
			}
		}
		return nil, err
	}

	tcpAddr := ln.Addr().(*net.TCPAddr)
	boundHost := tcpAddr.IP.String()
	if strings.Contains(boundHost, ":") {
		boundHost = "[" + boundHost + "]"
	}
	boundURL := fmt.Sprintf("http://%s:%d", boundHost, tcpAddr.Port)

	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		errCh <- srv.Serve(ln)
	}()

	if !quiet {
		logger.Printf("[server] Bound and listening at %s", boundURL)
	}

	return &RunningServer{
		Server: srv,
		Host:   tcpAddr.IP.String(),
		Port:   tcpAddr.Port,
		URL:    boundURL,
		errCh:  errCh,
	}, nil
}
