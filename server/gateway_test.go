package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

type roundTripFunc func(req *http.Request) (*http.Response, error)

func (f roundTripFunc) Do(req *http.Request) (*http.Response, error) {
	return f(req)
}

func makeJSONResponse(status int, body string, extraHeaders map[string]string) *http.Response {
	hdr := make(http.Header)
	hdr.Set("Content-Type", "application/json")
	for k, v := range extraHeaders {
		hdr.Set(k, v)
	}
	return &http.Response{
		StatusCode: status,
		Header:     hdr,
		Body:       io.NopCloser(strings.NewReader(body)),
	}
}

func TestIsDefaultAllowedRestOrigin(t *testing.T) {
	cases := []struct {
		raw  string
		want bool
	}{
		{"https://srv01.homematic.com:6969", true},
		{"https://srv01.homematic.com", true},
		{"https://srv01.homematic.com:443", true},
		{"http://srv01.homematic.com:6969", false},
		{"https://evil.example.com:6969", false},
		{"https://127.0.0.1:6969", false},
		{"https://srv01.homematic.com:22", false},
	}

	for _, tc := range cases {
		u, err := url.Parse(tc.raw)
		if err != nil {
			t.Fatalf("url.Parse(%q) unexpected error: %v", tc.raw, err)
		}
		if got := IsDefaultAllowedRestOrigin(u); got != tc.want {
			t.Errorf("IsDefaultAllowedRestOrigin(%q) = %v, want %v", tc.raw, got, tc.want)
		}
	}
}

func TestHealthAndEmbeddedSPAFallback(t *testing.T) {
	memFS := fstest.MapFS{
		"index.html":    {Data: []byte("<!doctype html><html><body>SPA SHELL</body></html>")},
		"assets/app.js": {Data: []byte("console.log('ok');")},
	}

	srv := httptest.NewServer(NewHandler(Options{
		Quiet:    true,
		StaticFS: memFS,
	}))
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatalf("GET /api/health: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var health map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	if health["ok"] != true || health["mode"] != "hmip-host-gateway" {
		t.Fatalf("unexpected health payload: %#v", health)
	}

	spaResp, err := http.Get(srv.URL + "/rooms/living")
	if err != nil {
		t.Fatalf("GET /rooms/living: %v", err)
	}
	defer spaResp.Body.Close()
	if spaResp.StatusCode != http.StatusOK {
		t.Fatalf("SPA fallback status = %d, want 200", spaResp.StatusCode)
	}
	spaBody, _ := io.ReadAll(spaResp.Body)
	if !strings.Contains(string(spaBody), "SPA SHELL") {
		t.Fatalf("unexpected SPA fallback body: %s", string(spaBody))
	}

	assetResp, err := http.Get(srv.URL + "/assets/app.js")
	if err != nil {
		t.Fatalf("GET /assets/app.js: %v", err)
	}
	defer assetResp.Body.Close()
	if assetResp.StatusCode != http.StatusOK {
		t.Fatalf("asset status = %d, want 200", assetResp.StatusCode)
	}
}

func TestStaticFaviconIsServed(t *testing.T) {
	favicon := []byte{0x00, 0x00, 0x01, 0x00, 0x01, 0x00}
	memFS := fstest.MapFS{
		"index.html":  {Data: []byte("<!doctype html><html><body>SPA SHELL</body></html>")},
		"favicon.ico": {Data: favicon},
	}

	srv := httptest.NewServer(NewHandler(Options{
		Quiet:    true,
		StaticFS: memFS,
	}))
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/favicon.ico")
	if err != nil {
		t.Fatalf("GET /favicon.ico: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	body, _ := io.ReadAll(resp.Body)
	if !bytes.Equal(body, favicon) {
		t.Fatalf("favicon body = %q, want %q", body, favicon)
	}
}

func TestDevURLRedirectsNonAPIRoutes(t *testing.T) {
	srv := httptest.NewServer(NewHandler(Options{
		Quiet:  true,
		DevURL: "http://127.0.0.1:5173",
	}))
	defer srv.Close()

	client := &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	uiResp, err := client.Get(srv.URL + "/rooms")
	if err != nil {
		t.Fatalf("GET /rooms: %v", err)
	}
	uiResp.Body.Close()
	if uiResp.StatusCode != http.StatusFound {
		t.Fatalf("status = %d, want 302", uiResp.StatusCode)
	}
	if loc := uiResp.Header.Get("Location"); loc != "http://127.0.0.1:5173/rooms" {
		t.Fatalf("Location = %q, want http://127.0.0.1:5173/rooms", loc)
	}

	apiResp, err := client.Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatalf("GET /api/health: %v", err)
	}
	apiResp.Body.Close()
	if apiResp.StatusCode != http.StatusOK {
		t.Fatalf("/api/health status = %d, want 200", apiResp.StatusCode)
	}
}

func TestGatewayValidationAndDisallowedOrigin(t *testing.T) {
	doer := roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return makeJSONResponse(200, `{"urlREST":"https://evil.example.com:6969"}`, nil), nil
	})

	srv := httptest.NewServer(NewHandler(Options{
		Quiet:      true,
		HTTPClient: doer,
	}))
	defer srv.Close()

	// Missing endpoint
	r1, err := http.Post(srv.URL+"/api/hmip", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	r1.Body.Close()
	if r1.StatusCode != http.StatusBadRequest || r1.Header.Get("X-Hmip-Proxy-Error") != "1" {
		t.Fatalf("missing endpoint: status=%d proxyErr=%q", r1.StatusCode, r1.Header.Get("X-Hmip-Proxy-Error"))
	}

	// Path traversal
	reqDot, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/hmip/home/..%2Fsecret", nil)
	reqDot.Header.Set("ACCESSPOINT-ID", "3014F711A000000000000001")
	reqDot.Header.Set("CLIENTAUTH", "HASH_001")
	r2, err := http.DefaultClient.Do(reqDot)
	if err != nil {
		t.Fatal(err)
	}
	r2.Body.Close()
	if r2.StatusCode != http.StatusBadRequest || r2.Header.Get("X-Hmip-Proxy-Error") != "1" {
		t.Fatalf("path traversal: status=%d proxyErr=%q", r2.StatusCode, r2.Header.Get("X-Hmip-Proxy-Error"))
	}

	// Invalid ACCESSPOINT-ID
	reqBadSgtin, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/hmip/home/getCurrentState", nil)
	reqBadSgtin.Header.Set("ACCESSPOINT-ID", "NOT_VALID")
	reqBadSgtin.Header.Set("CLIENTAUTH", "HASH_001")
	r3, err := http.DefaultClient.Do(reqBadSgtin)
	if err != nil {
		t.Fatal(err)
	}
	r3.Body.Close()
	if r3.StatusCode != http.StatusBadRequest || r3.Header.Get("X-Hmip-Proxy-Error") != "1" {
		t.Fatalf("bad sgtin: status=%d proxyErr=%q", r3.StatusCode, r3.Header.Get("X-Hmip-Proxy-Error"))
	}

	// Disallowed urlREST returned by lookup
	reqEvilHost, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/hmip/home/getCurrentState", strings.NewReader("{}"))
	reqEvilHost.Header.Set("Content-Type", "application/json")
	reqEvilHost.Header.Set("ACCESSPOINT-ID", "3014F711A000000000000002")
	reqEvilHost.Header.Set("CLIENTAUTH", "HASH_002")
	r4, err := http.DefaultClient.Do(reqEvilHost)
	if err != nil {
		t.Fatal(err)
	}
	b4, _ := io.ReadAll(r4.Body)
	r4.Body.Close()
	if r4.StatusCode != http.StatusBadGateway || r4.Header.Get("X-Hmip-Proxy-Error") != "1" {
		t.Fatalf("disallowed lookup host: status=%d proxyErr=%q body=%s", r4.StatusCode, r4.Header.Get("X-Hmip-Proxy-Error"), string(b4))
	}
}

func TestGatewayGetHostCachesShardOriginAndColdLookupEviction(t *testing.T) {
	type captured struct {
		url     string
		headers http.Header
		body    string
		hasBody bool
	}
	var calls []captured
	mode := "normal"

	doer := roundTripFunc(func(req *http.Request) (*http.Response, error) {
		var bodyStr string
		hasBody := false
		if req.Body != nil {
			b, _ := io.ReadAll(req.Body)
			bodyStr = string(b)
			hasBody = len(b) > 0
		}
		calls = append(calls, captured{
			url:     req.URL.String(),
			headers: req.Header.Clone(),
			body:    bodyStr,
			hasBody: hasBody,
		})

		if mode == "fail_first_rest" && !strings.HasSuffix(req.URL.String(), "/getHost") {
			mode = "recover"
			return nil, errors.New("ECONNREFUSED upstream")
		}

		if req.URL.String() == DefaultLookupURL {
			host := "https://srv03.homematic.com:6969"
			if mode == "recover" {
				host = "https://srv04.homematic.com:6969"
			}
			return makeJSONResponse(200, `{"urlREST":"`+host+`"}`, nil), nil
		}

		if strings.HasSuffix(req.URL.String(), "/activateAbsencePermanent") {
			return makeJSONResponse(429, `{"errorCode":"RATE_LIMIT"}`, map[string]string{"Retry-After": "3"}), nil
		}

		return makeJSONResponse(200, `{"home":{"id":"h1"}}`, nil), nil
	})

	srv := httptest.NewServer(NewHandler(Options{
		Quiet:      true,
		HTTPClient: doer,
	}))
	defer srv.Close()

	sgtin := "3014F711A000000000000003"

	// 1. /api/hmip/getHost attaches DefaultLookupURL and warms cache
	req1, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/hmip/getHost", strings.NewReader(`{"id":"`+sgtin+`"}`))
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("VERSION", "12")
	req1.Header.Set("CLIENTAUTH", "HASH_003")
	req1.Header.Set("ACCESSPOINT-ID", sgtin)
	res1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatal(err)
	}
	res1.Body.Close()
	if res1.StatusCode != 200 {
		t.Fatalf("getHost status = %d", res1.StatusCode)
	}
	if len(calls) != 1 || calls[0].url != DefaultLookupURL {
		t.Fatalf("unexpected calls after getHost: %#v", calls)
	}

	// 2. Next call uses cached shard host (no extra lookup)
	req2, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/hmip/home/getCurrentState", strings.NewReader(`{"id":"`+sgtin+`"}`))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("VERSION", "12")
	req2.Header.Set("CLIENTAUTH", "HASH_003")
	req2.Header.Set("AUTHTOKEN", "TOKEN_003")
	req2.Header.Set("ACCESSPOINT-ID", sgtin)
	res2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	res2.Body.Close()
	if res2.StatusCode != 200 || len(calls) != 2 || calls[1].url != "https://srv03.homematic.com:6969/hmip/home/getCurrentState" {
		t.Fatalf("unexpected state call: status=%d calls=%#v", res2.StatusCode, calls)
	}
	if calls[1].headers.Get("AUTHTOKEN") != "TOKEN_003" {
		t.Fatalf("expected AUTHTOKEN forwarded")
	}

	// 3. Cold-cache SGTIN with empty POST body -> auto lookup + nil body + 429 Retry-After + CORS
	sgtin2 := "3014F711A000000000009999"
	req3, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/hmip/home/heating/activateAbsencePermanent", nil)
	req3.Header.Set("Origin", "http://localhost:5173")
	req3.Header.Set("Content-Type", "application/json")
	req3.Header.Set("VERSION", "12")
	req3.Header.Set("CLIENTAUTH", "HASH_999")
	req3.Header.Set("AUTHTOKEN", "SECRET_TOKEN")
	req3.Header.Set("ACCESSPOINT-ID", sgtin2)
	req3.Header.Set("X-Evil-Header", "drop-me")
	res3, err := http.DefaultClient.Do(req3)
	if err != nil {
		t.Fatal(err)
	}
	res3.Body.Close()
	if res3.StatusCode != 429 || res3.Header.Get("Retry-After") != "3" || res3.Header.Get("Access-Control-Allow-Origin") != "http://localhost:5173" {
		t.Fatalf("unexpected 429 response: status=%d retry=%q cors=%q", res3.StatusCode, res3.Header.Get("Retry-After"), res3.Header.Get("Access-Control-Allow-Origin"))
	}
	if len(calls) != 4 || calls[2].url != DefaultLookupURL || calls[3].url != "https://srv03.homematic.com:6969/hmip/home/heating/activateAbsencePermanent" {
		t.Fatalf("unexpected cold-cache call sequence: %#v", calls)
	}
	if calls[3].hasBody {
		t.Fatalf("expected empty body omitted upstream, got %q", calls[3].body)
	}
	if calls[3].headers.Get("X-Evil-Header") != "" {
		t.Fatalf("expected X-Evil-Header stripped")
	}

	// 4. Upstream error evicts cached origin for sgtin and next call re-resolves
	mode = "fail_first_rest"
	req4, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/hmip/home/getCurrentState", strings.NewReader(`{}`))
	req4.Header.Set("CLIENTAUTH", "HASH_003")
	req4.Header.Set("AUTHTOKEN", "TOKEN_003")
	req4.Header.Set("ACCESSPOINT-ID", sgtin)
	res4, err := http.DefaultClient.Do(req4)
	if err != nil {
		t.Fatal(err)
	}
	res4.Body.Close()
	if res4.StatusCode != http.StatusBadGateway || res4.Header.Get("X-Hmip-Proxy-Error") != "1" {
		t.Fatalf("expected 502 gateway error, got %d", res4.StatusCode)
	}

	req5, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/hmip/home/getCurrentState", strings.NewReader(`{}`))
	req5.Header.Set("CLIENTAUTH", "HASH_003")
	req5.Header.Set("AUTHTOKEN", "TOKEN_003")
	req5.Header.Set("ACCESSPOINT-ID", sgtin)
	res5, err := http.DefaultClient.Do(req5)
	if err != nil {
		t.Fatal(err)
	}
	res5.Body.Close()
	if res5.StatusCode != 200 {
		t.Fatalf("expected recovery 200, got %d", res5.StatusCode)
	}
	last := calls[len(calls)-1]
	if last.url != "https://srv04.homematic.com:6969/hmip/home/getCurrentState" {
		t.Fatalf("expected re-resolved shard srv04, got %s", last.url)
	}
}

func TestStartValidationAndPortConflict(t *testing.T) {
	if _, err := Start(StartOptions{Host: "", Port: 7420}); err == nil {
		t.Fatalf("expected error for empty host")
	}
	if _, err := Start(StartOptions{Host: "127.0.0.1", Port: -1}); err == nil {
		t.Fatalf("expected error for negative port")
	}
	if _, err := Start(StartOptions{Host: "127.0.0.1", Port: 70000}); err == nil {
		t.Fatalf("expected error for out-of-range port")
	}

	tmpDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(tmpDir, "index.html"), []byte("<h1>OK</h1>"), 0644)

	first, err := Start(StartOptions{
		Host: "127.0.0.1",
		Port: 0,
		AppOptions: Options{
			Quiet:     true,
			StaticDir: tmpDir,
		},
	})
	if err != nil {
		t.Fatalf("Start first: %v", err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = first.Close(ctx)
	}()

	resp, err := http.Get(first.URL + "/api/health")
	if err != nil {
		t.Fatalf("health check failed: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("health status = %d", resp.StatusCode)
	}

	if _, err := Start(StartOptions{
		Host: "127.0.0.1",
		Port: first.Port,
		AppOptions: Options{
			Quiet:     true,
			StaticDir: tmpDir,
		},
	}); err == nil || !strings.Contains(err.Error(), "EADDRINUSE") {
		t.Fatalf("expected EADDRINUSE conflict error, got: %v", err)
	}
}
