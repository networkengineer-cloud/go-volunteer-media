package telemetry

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	metricnoop "go.opentelemetry.io/otel/metric/noop"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	semconv "go.opentelemetry.io/otel/semconv/v1.28.0"
)

// weakTestCertPEM is a throwaway self-signed cert (not a secret; borrowed
// from the otlptracehttp test suite) used only to give the OTLP exporter's
// TLS config a non-nil cert pool so we can force a real, synchronous
// construction-time error (see TestInit_ExporterSetupError_FallsBackToNoOp).
const weakTestCertPEM = `
-----BEGIN CERTIFICATE-----
MIIBhzCCASygAwIBAgIRANHpHgAWeTnLZpTSxCKs0ggwCgYIKoZIzj0EAwIwEjEQ
MA4GA1UEChMHb3RlbC1nbzAeFw0yMTA0MDExMzU5MDNaFw0yMTA0MDExNDU5MDNa
MBIxEDAOBgNVBAoTB290ZWwtZ28wWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAS9
nWSkmPCxShxnp43F+PrOtbGV7sNfkbQ/kxzi9Ego0ZJdiXxkmv/C05QFddCW7Y0Z
sJCLHGogQsYnWJBXUZOVo2MwYTAOBgNVHQ8BAf8EBAMCB4AwEwYDVR0lBAwwCgYI
KwYBBQUHAwEwDAYDVR0TAQH/BAIwADAsBgNVHREEJTAjgglsb2NhbGhvc3SHEAAA
AAAAAAAAAAAAAAAAAAGHBH8AAAEwCgYIKoZIzj0EAwIDSQAwRgIhANwZVVKvfvQ/
1HXsTvgH+xTQswOwSSKYJ1cVHQhqK7ZbAiEAus8NxpTRnp5DiTMuyVmhVNPB+bVH
Lhnm4N/QDk5rek0=
-----END CERTIFICATE-----
`

func TestBuildResource_IncludesServiceVersion(t *testing.T) {
	res, err := buildResource(context.Background(), "test-service", "test", "abc1234")
	if err != nil {
		t.Fatalf("buildResource: %v", err)
	}
	found := false
	for _, kv := range res.Attributes() {
		if kv.Key == semconv.ServiceVersionKey && kv.Value.AsString() == "abc1234" {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected service.version=abc1234 in resource attributes, got %v", res.Attributes())
	}
}

func resourceAttr(t *testing.T, ctx context.Context, key attribute.Key) (string, bool) {
	t.Helper()
	res, err := buildResource(ctx, "test-service", "test", "abc1234")
	if err != nil {
		t.Fatalf("buildResource: %v", err)
	}
	v, ok := res.Set().Value(key)
	return v.AsString(), ok
}

func TestBuildResource_ServiceInstanceIDFromReplicaName(t *testing.T) {
	t.Setenv("CONTAINER_APP_REPLICA_NAME", "api--abc123-7d9f-xyz")
	got, ok := resourceAttr(t, context.Background(), semconv.ServiceInstanceIDKey)
	if !ok || got != "api--abc123-7d9f-xyz" {
		t.Fatalf("service.instance.id = %q (present=%v), want replica name", got, ok)
	}
}

func TestBuildResource_ServiceInstanceIDFallsBackToHostname(t *testing.T) {
	t.Setenv("CONTAINER_APP_REPLICA_NAME", "")
	host, err := os.Hostname()
	if err != nil || host == "" {
		t.Skip("hostname unavailable on this machine")
	}
	got, ok := resourceAttr(t, context.Background(), semconv.ServiceInstanceIDKey)
	if !ok || got != host {
		t.Fatalf("service.instance.id = %q (present=%v), want hostname %q", got, ok, host)
	}
}

// TestInit_DropsHTTPBodySizeHistograms goes through Init and the real OTLP
// exporter, so it also fails if initMetrics stops applying metricViews.
// Metric names appear verbatim in the uncompressed protobuf body.
func TestInit_DropsHTTPBodySizeHistograms(t *testing.T) {
	var mu sync.Mutex
	var exported bytes.Buffer
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/metrics" {
			mu.Lock()
			_, _ = exported.ReadFrom(r.Body)
			mu.Unlock()
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", server.URL)
	t.Setenv("OTEL_EXPORTER_OTLP_COMPRESSION", "none")

	ctx := context.Background()
	Init(ctx, "test-service", "test", "test-version")
	defer func() { _ = Shutdown(ctx) }()

	for _, name := range []string{
		"http.server.request.body.size",
		"http.server.response.body.size",
		"http.server.request.duration",
	} {
		h, err := Meter("test").Int64Histogram(name)
		if err != nil {
			t.Fatalf("create %s: %v", name, err)
		}
		h.Record(ctx, 42)
	}
	if err := FlushMetrics(ctx); err != nil {
		t.Fatalf("FlushMetrics: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if !bytes.Contains(exported.Bytes(), []byte("http.server.request.duration")) {
		t.Fatal("http.server.request.duration was not exported; other HTTP metrics must be kept")
	}
	for _, name := range []string{"http.server.request.body.size", "http.server.response.body.size"} {
		if bytes.Contains(exported.Bytes(), []byte(name)) {
			t.Errorf("%s was exported, want it dropped", name)
		}
	}
}

func TestFlushMetrics_NoOpWhenDisabled(t *testing.T) {
	prev := otel.GetMeterProvider()
	otel.SetMeterProvider(metricnoop.NewMeterProvider())
	defer otel.SetMeterProvider(prev)

	if err := FlushMetrics(context.Background()); err != nil {
		t.Fatalf("FlushMetrics with telemetry disabled: %v", err)
	}
}

func TestInit_NoEndpoint_IsNoOp(t *testing.T) {
	os.Unsetenv("OTEL_EXPORTER_OTLP_ENDPOINT")

	Init(context.Background(), "test-service", "test", "test-version")

	if err := Shutdown(context.Background()); err != nil {
		t.Fatalf("Shutdown returned error after no-op Init: %v", err)
	}
}

func TestInit_WithEndpoint_ConfiguresProviders(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", server.URL)
	t.Setenv("OTEL_EXPORTER_OTLP_INSECURE", "true")

	Init(context.Background(), "test-service", "test", "test-version")

	if err := Shutdown(context.Background()); err != nil {
		t.Fatalf("Shutdown returned error: %v", err)
	}
}

// TestInit_ExporterSetupError_FallsBackToNoOp forces a real, synchronous
// error out of the OTLP trace exporter's construction and asserts Init falls
// back to a fresh no-op tracer provider instead of leaving the global tracer
// provider pointing at whatever partially-initialized (and now shut-down)
// real provider Init had configured so far.
//
// otlptracehttp.New(ctx) is otherwise "lazy" — a merely unreachable or even
// malformed OTEL_EXPORTER_OTLP_ENDPOINT does not error synchronously,
// because the exporter's env-var URL parsing swallows its own errors (see
// otlptracehttp's internal envconfig.WithURL, which logs via
// otel's global error handler and returns rather than surfacing the parse
// error to the caller) and network reachability is only checked on first
// export. The one construction-time check that *does* return an error
// synchronously is otlptracehttp's client.Start: it rejects an exporter
// configured with OTEL_EXPORTER_OTLP_INSECURE=true and a non-nil TLS
// config at the same time (contradictory: insecure transport + a
// configured cert pool). Supplying OTEL_EXPORTER_OTLP_CERTIFICATE
// (pointing at a valid PEM file) alongside OTEL_EXPORTER_OTLP_INSECURE=true
// reliably triggers that check without any network I/O.
func TestInit_ExporterSetupError_FallsBackToNoOp(t *testing.T) {
	certPath := filepath.Join(t.TempDir(), "weak-cert.pem")
	if err := os.WriteFile(certPath, []byte(weakTestCertPEM), 0o600); err != nil {
		t.Fatalf("failed to write test cert: %v", err)
	}

	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://localhost:4318")
	t.Setenv("OTEL_EXPORTER_OTLP_INSECURE", "true")
	t.Setenv("OTEL_EXPORTER_OTLP_CERTIFICATE", certPath)

	Init(context.Background(), "test-service", "test", "test-version")

	_, span := otel.Tracer("test").Start(context.Background(), "test-span")
	defer span.End()
	if span.IsRecording() {
		t.Fatal("expected global tracer provider to fall back to a non-recording no-op provider after a failed Init")
	}

	if err := Shutdown(context.Background()); err != nil {
		t.Fatalf("Shutdown returned error after failed Init: %v", err)
	}
}

func TestSetSpanAttributes_SetsAttributesOnActiveSpan(t *testing.T) {
	exporter := tracetest.NewInMemoryExporter()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSyncer(exporter), sdktrace.WithSampler(sdktrace.AlwaysSample()))
	ctx, span := tp.Tracer("test").Start(context.Background(), "test-span")

	SetSpanAttributes(ctx, attribute.String("auth_failure_reason", "token_expired"))
	span.End()

	spans := exporter.GetSpans()
	if len(spans) != 1 {
		t.Fatalf("expected 1 recorded span, got %d", len(spans))
	}
	found := false
	for _, a := range spans[0].Attributes {
		if string(a.Key) == "auth_failure_reason" && a.Value.AsString() == "token_expired" {
			found = true
		}
	}
	if !found {
		t.Fatalf("expected auth_failure_reason=token_expired attribute, got %v", spans[0].Attributes)
	}
}

func TestSetSpanAttributes_NoOpWithoutActiveSpan(t *testing.T) {
	// Must not panic when ctx carries no span — the common case for a call
	// site invoked outside any request (or in a test with no tracer wired
	// up).
	SetSpanAttributes(context.Background(), attribute.String("k", "v"))
}

func TestNewExporterHTTPClient_EnablesHTTP2PingHealthChecks(t *testing.T) {
	c := newExporterHTTPClient()

	if c.Timeout != exporterHTTPTimeout {
		t.Errorf("client timeout = %v, want %v", c.Timeout, exporterHTTPTimeout)
	}
	tr, ok := c.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("transport is %T, want *http.Transport", c.Transport)
	}
	if !tr.ForceAttemptHTTP2 {
		t.Error("ForceAttemptHTTP2 is false; the OTLP gateway is reached over HTTP/2")
	}
	if tr.Proxy == nil {
		t.Error("Proxy is nil; HTTPS_PROXY from the environment would be ignored")
	}
	if tr.HTTP2 == nil {
		t.Fatal("HTTP2 config is nil, so dead HTTP/2 connections are never pinged")
	}
	if tr.HTTP2.SendPingTimeout <= 0 || tr.HTTP2.PingTimeout <= 0 {
		t.Errorf("HTTP/2 ping timeouts = %v/%v, want both > 0", tr.HTTP2.SendPingTimeout, tr.HTTP2.PingTimeout)
	}
	if total := tr.HTTP2.SendPingTimeout + tr.HTTP2.PingTimeout; total >= time.Minute {
		t.Errorf("a dead connection would linger %v before being dropped, want under a minute", total)
	}
}

func TestNewExporterHTTPClient_ReturnsSeparateTransports(t *testing.T) {
	a, b := newExporterHTTPClient(), newExporterHTTPClient()
	if a.Transport == b.Transport {
		t.Error("exporters share a transport; one wedged connection pool would stall every signal")
	}
}
