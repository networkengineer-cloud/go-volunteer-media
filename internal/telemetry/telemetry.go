package telemetry

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/log/global"
	lognoop "go.opentelemetry.io/otel/log/noop"
	"go.opentelemetry.io/otel/metric"
	metricnoop "go.opentelemetry.io/otel/metric/noop"
	"go.opentelemetry.io/otel/trace"
	tracenoop "go.opentelemetry.io/otel/trace/noop"

	"go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploghttp"
	"go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetrichttp"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.28.0"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/logging"
)

// mu guards shutdownFuncs and enabled. Init runs once at startup, but
// Shutdown can be invoked concurrently from main's deferred call and from
// logging's FATAL shutdown-hook path (a listener failure and a graceful
// shutdown can both trigger a logger.Fatal around the same time), and
// Enabled is read from arbitrary request-handling goroutines.
var mu sync.Mutex

// shutdownFuncs holds cleanup callbacks for whichever providers Init configured.
// Empty when Init was a no-op (OTEL_EXPORTER_OTLP_ENDPOINT unset) or after a
// failed Init fell back to no-op providers, so its length doubles as whether
// telemetry is currently exporting to a real backend — Init runs once,
// synchronously, at startup before any concurrent reader could observe it
// mid-loop, so there's no window where a partially-populated shutdownFuncs
// would misreport this.
var shutdownFuncs []func(context.Context) error

// Enabled reports whether telemetry is currently exporting to a real
// backend. False before Init runs, when OTEL_EXPORTER_OTLP_ENDPOINT is
// unset, or after a failed Init fell back to no-op providers. Callers use
// this to skip work that's only worth doing when something is actually
// listening (e.g. registering a per-query tracing plugin).
func Enabled() bool {
	mu.Lock()
	defer mu.Unlock()
	return len(shutdownFuncs) != 0
}

// Init configures global OpenTelemetry trace, metric, and log providers from
// OTEL_EXPORTER_OTLP_ENDPOINT and the other standard OTEL_EXPORTER_OTLP_*
// env vars (read automatically by the OTLP exporters). Exceptions: because
// each exporter is given its own HTTP client (see newExporterHTTPClient),
// the _TIMEOUT and TLS (_CERTIFICATE, _CLIENT_CERTIFICATE, _CLIENT_KEY) vars
// and their per-signal forms have no effect; the request timeout is fixed at
// exporterHTTPTimeout. No environment sets them today. If the endpoint is
// unset, Init leaves OTel's default no-op providers in place, so the app
// behaves identically with zero telemetry configuration (local dev, CI).
// Telemetry setup failure is never fatal to application startup — Init logs
// a warning and falls back to no-op providers instead of returning an error.
//
// Per-signal overrides: each exporter also independently checks a
// signal-specific env var before falling back to the generic one above —
// OTEL_EXPORTER_OTLP_TRACES_HEADERS / _METRICS_HEADERS / _LOGS_HEADERS (and
// the _ENDPOINT equivalents), per the OTel spec's env var precedence. None
// are set today: our OTLP backend is Grafana Cloud (see terraform/
// environments/{dev,prod}/main.tf), whose gateway takes all three signals on
// one endpoint with a single Basic-auth OTEL_EXPORTER_OTLP_HEADERS. They are
// only needed for a backend that routes signals separately.
func Init(ctx context.Context, serviceName, environment, version string) {
	endpoint := os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT")
	if endpoint == "" {
		logging.Info("OTEL_EXPORTER_OTLP_ENDPOINT not set, telemetry disabled (using no-op providers)")
		return
	}

	// Exporter construction above only ever fails synchronously on a
	// malformed config; a wrong host/token/unreachable endpoint instead
	// fails later, asynchronously, inside the SDK's background batch
	// export goroutines. Without this handler those failures vanish
	// silently — routing them through our own logger is the only way an
	// operator finds out telemetry stopped exporting.
	otel.SetErrorHandler(otel.ErrorHandlerFunc(func(err error) {
		logging.WithField("error", err.Error()).Warn("opentelemetry reported an internal error")
	}))

	res, err := buildResource(ctx, serviceName, environment, version)
	if err != nil {
		logging.WithField("error", err.Error()).Warn("failed to build otel resource, falling back to no-op telemetry providers")
		return
	}

	if err := initTraces(ctx, res); err != nil {
		logging.WithField("error", err.Error()).Warn("failed to init otel tracing, falling back to no-op telemetry providers")
		fallback(ctx)
		return
	}
	if err := initMetrics(ctx, res); err != nil {
		logging.WithField("error", err.Error()).Warn("failed to init otel metrics, falling back to no-op telemetry providers")
		fallback(ctx)
		return
	}
	if err := initLogs(ctx, res); err != nil {
		logging.WithField("error", err.Error()).Warn("failed to init otel logs, falling back to no-op telemetry providers")
		fallback(ctx)
		return
	}

	logging.WithField("endpoint", endpoint).Info("OpenTelemetry initialized")
}

// buildResource constructs the OTel resource identifying this process —
// service name, version (git SHA, or "dev" outside a versioned build), and
// deployment environment, plus service.instance.id when one is known. Split
// out from Init so it's unit-testable without spinning up real exporters.
func buildResource(ctx context.Context, serviceName, environment, version string) (*resource.Resource, error) {
	attrs := []attribute.KeyValue{
		semconv.ServiceName(serviceName),
		semconv.ServiceVersion(version),
		semconv.DeploymentEnvironmentName(environment),
	}
	if id := serviceInstanceID(); id != "" {
		attrs = append(attrs, semconv.ServiceInstanceID(id))
	}
	return resource.New(ctx, resource.WithAttributes(attrs...))
}

// serviceInstanceID identifies this replica so that several replicas
// exporting the same metric series don't overwrite each other in the
// backend. Azure Container Apps sets CONTAINER_APP_REPLICA_NAME; elsewhere
// the hostname is the best stable-per-process identifier. Returns "" when
// neither is available.
func serviceInstanceID() string {
	if name := os.Getenv("CONTAINER_APP_REPLICA_NAME"); name != "" {
		return name
	}
	host, err := os.Hostname()
	if err != nil {
		return ""
	}
	return host
}

// fallback tears down any providers Init already configured before a later
// step failed, then restores fresh no-op providers as the global tracer,
// meter, and logger providers. Without this, a partial failure (e.g. traces
// configured successfully but metrics failed) would leave the global tracer
// provider pointing at a real-but-shut-down provider instead of a working
// no-op, silently breaking every subsequent otel.Tracer(...) call. Shutdown
// already clears shutdownFuncs and enabled, so fallback only adds the no-op
// provider swap on top of it.
func fallback(ctx context.Context) {
	if err := Shutdown(ctx); err != nil {
		logging.WithField("error", err.Error()).Warn("failed to clean up partially-initialized telemetry providers")
	}
	otel.SetTracerProvider(tracenoop.NewTracerProvider())
	otel.SetMeterProvider(metricnoop.NewMeterProvider())
	global.SetLoggerProvider(lognoop.NewLoggerProvider())
}

// Exporter HTTP settings. The OTLP exporters' built-in transport speaks
// HTTP/2 to the gateway but never pings the connection, so a connection that
// dies without a FIN/RST keeps being reused until the kernel gives up on TCP
// retransmits (~15 minutes on Linux). That is exactly what silenced
// production metrics on 2026-12-08 from 03:20 to 03:37 UTC while logs and
// traces, on their own connections, kept flowing. Pinging an idle HTTP/2
// connection lets the transport notice and drop a dead one in under a
// minute, so the next export dials a fresh connection.
const (
	exporterHTTPTimeout   = 10 * time.Second // matches the exporters' default OTEL_EXPORTER_OTLP_TIMEOUT
	exporterHTTP2PingIdle = 30 * time.Second // send a ping after this long with no frames received
	exporterHTTP2PingWait = 15 * time.Second // close the connection if the ping isn't answered in time
)

// newExporterHTTPClient returns an HTTP client for one OTLP exporter. Each
// signal gets its own client (and so its own connection pool), as with the
// exporters' defaults, so one wedged connection can't stall the others.
// Settings mirror the exporters' built-in transport, plus HTTP/2 health
// checks. Supplying a client means TLS settings from
// OTEL_EXPORTER_OTLP_CERTIFICATE / _CLIENT_* env vars are not applied; no
// environment sets them today.
func newExporterHTTPClient() *http.Client {
	transport := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   30 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          100,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		HTTP2: &http.HTTP2Config{
			SendPingTimeout: exporterHTTP2PingIdle,
			PingTimeout:     exporterHTTP2PingWait,
		},
	}
	return &http.Client{Transport: transport, Timeout: exporterHTTPTimeout}
}

func initTraces(ctx context.Context, res *resource.Resource) error {
	exporter, err := otlptracehttp.New(ctx, otlptracehttp.WithHTTPClient(newExporterHTTPClient()))
	if err != nil {
		return err
	}
	tp := sdktrace.NewTracerProvider(
		sdktrace.WithBatcher(exporter),
		sdktrace.WithResource(res),
		sdktrace.WithSampler(traceSampler()),
	)
	otel.SetTracerProvider(tp)
	mu.Lock()
	shutdownFuncs = append(shutdownFuncs, tp.Shutdown)
	mu.Unlock()
	return nil
}

// traceSampler builds the root sampler from OTEL_TRACES_SAMPLER_ARG, the
// standard OTel env var for a sampling ratio (see
// https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/).
// Unset or invalid falls back to sampling every trace, preserving this
// package's original behavior — the knob exists so ingest volume/cost can be
// dialed down later without a code change, once traffic warrants it.
func traceSampler() sdktrace.Sampler {
	ratio := 1.0
	if arg := os.Getenv("OTEL_TRACES_SAMPLER_ARG"); arg != "" {
		if parsed, err := strconv.ParseFloat(arg, 64); err == nil && parsed >= 0 && parsed <= 1 {
			ratio = parsed
		} else {
			logging.WithField("value", arg).Warn("invalid OTEL_TRACES_SAMPLER_ARG, sampling every trace")
		}
	}
	return sdktrace.ParentBased(sdktrace.TraceIDRatioBased(ratio))
}

func initMetrics(ctx context.Context, res *resource.Resource) error {
	exporter, err := otlpmetrichttp.New(ctx, otlpmetrichttp.WithHTTPClient(newExporterHTTPClient()))
	if err != nil {
		return err
	}
	opts := []sdkmetric.Option{
		sdkmetric.WithReader(sdkmetric.NewPeriodicReader(exporter)),
		sdkmetric.WithResource(res),
	}
	for _, v := range metricViews() {
		opts = append(opts, sdkmetric.WithView(v))
	}
	mp := sdkmetric.NewMeterProvider(opts...)
	otel.SetMeterProvider(mp)
	mu.Lock()
	shutdownFuncs = append(shutdownFuncs, mp.Shutdown)
	mu.Unlock()
	return nil
}

// droppedInstruments are metrics we don't export. otelgin's HTTP body-size
// histograms (http_server_{request,response}_body_size_bytes in Prometheus)
// were ~1,250 of the app's ~2,100 series and nothing reads them.
var droppedInstruments = []string{
	"http.server.request.body.size",
	"http.server.response.body.size",
}

// metricViews returns the SDK views applied to the MeterProvider.
func metricViews() []sdkmetric.View {
	views := make([]sdkmetric.View, 0, len(droppedInstruments))
	for _, name := range droppedInstruments {
		views = append(views, sdkmetric.NewView(
			sdkmetric.Instrument{Name: name},
			sdkmetric.Stream{Aggregation: sdkmetric.AggregationDrop{}},
		))
	}
	return views
}

func initLogs(ctx context.Context, res *resource.Resource) error {
	exporter, err := otlploghttp.New(ctx, otlploghttp.WithHTTPClient(newExporterHTTPClient()))
	if err != nil {
		return err
	}
	lp := sdklog.NewLoggerProvider(
		sdklog.WithProcessor(sdklog.NewBatchProcessor(exporter)),
		sdklog.WithResource(res),
	)
	global.SetLoggerProvider(lp)
	mu.Lock()
	shutdownFuncs = append(shutdownFuncs, lp.Shutdown)
	mu.Unlock()
	return nil
}

// FlushMetrics exports everything recorded so far instead of waiting for the
// periodic reader's next tick (60s by default). A no-op when telemetry is
// disabled: the no-op and pre-Init global providers have nothing to flush.
func FlushMetrics(ctx context.Context) error {
	if mp, ok := otel.GetMeterProvider().(*sdkmetric.MeterProvider); ok {
		return mp.ForceFlush(ctx)
	}
	return nil
}

// Shutdown flushes and stops all configured providers. Safe to call even if
// Init was a no-op — shutdownFuncs is simply empty in that case. Safe to
// call concurrently: the shared state is drained under mu before running
// the (potentially slow) shutdown callbacks outside the lock.
func Shutdown(ctx context.Context) error {
	mu.Lock()
	fns := shutdownFuncs
	shutdownFuncs = nil
	mu.Unlock()

	var errs []error
	for _, fn := range fns {
		if err := fn(ctx); err != nil {
			errs = append(errs, err)
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("telemetry shutdown errors: %v", errs)
	}
	return nil
}

// RecordError records err on span and marks it failed with msg as the status
// description. Centralizes the record-error/set-status pair so every
// instrumented call site (email, GroupMe, blob storage, ...) reports
// failures the same way.
func RecordError(span trace.Span, err error, msg string) {
	span.RecordError(err)
	span.SetStatus(codes.Error, msg)
}

// Fail records err on span via RecordError and returns err unchanged.
// Collapses the "record + set status + return" sequence repeated at every
// instrumented call site's error paths into a single expression, e.g.
// `return telemetry.Fail(span, fmt.Errorf("...: %w", err), "...")`.
func Fail(span trace.Span, err error, msg string) error {
	RecordError(span, err, msg)
	return err
}

// SetSpanAttributes sets attrs on the span active in ctx, if any. A no-op
// when ctx carries no recording span — the single entry point handlers use
// to annotate "the current request span" (e.g. why a 401 happened) without
// each repeating the trace.SpanFromContext lookup themselves.
func SetSpanAttributes(ctx context.Context, attrs ...attribute.KeyValue) {
	trace.SpanFromContext(ctx).SetAttributes(attrs...)
}

// Tracer returns a named tracer via the current global TracerProvider. A
// single entry point for instrumented packages to obtain a tracer, instead
// of each one hand-declaring its own `otel.Tracer("...")` package var with
// an independently chosen name.
func Tracer(name string) trace.Tracer {
	return otel.Tracer(name)
}

// Meter returns a named meter via the current global MeterProvider, mirroring
// Tracer above. Safe to call before Init runs (e.g. from a package-level var
// or a handler factory invoked during route setup) — otel's global package
// returns a delegating meter that's transparently rebound once Init calls
// otel.SetMeterProvider, and instruments created against it forward to the
// real provider from then on.
func Meter(name string) metric.Meter {
	return otel.Meter(name)
}

// NewInstrument creates an OTel metric instrument (an Int64Counter,
// Float64Histogram, etc.) via create, logging a warning and returning
// whatever create returned if it errors, instead of every call site
// repeating the same "create, check err, log" block. Per the OTel API
// contract, an instrument is still safe to use (as an effective no-op) even
// when create returns an error, so callers never need a nil check. name is
// only used for the warning's log field — create is responsible for passing
// the instrument's real name/description to the meter.
func NewInstrument[T any](name string, create func() (T, error)) T {
	inst, err := create()
	if err != nil {
		logging.WithField("error", err.Error()).WithField("instrument", name).Warn("failed to create OTel instrument")
	}
	return inst
}
