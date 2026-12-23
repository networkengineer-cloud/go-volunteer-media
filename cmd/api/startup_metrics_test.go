package main

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"testing"
	"time"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/telemetry"
)

// TestNewEmailService_ExportsZeroCountersImmediately checks that the
// recipient counters reach the backend right after startup, not at the first
// periodic export 60s later. Metric names appear verbatim in the uncompressed
// protobuf body; their zero values are covered in internal/email.
//
// The body runs in a child process because OTel binds package-level
// instruments to the first MeterProvider set in a process, so any earlier
// test that sets one would keep the email counters from reaching this one.
func TestNewEmailService_ExportsZeroCountersImmediately(t *testing.T) {
	const childEnv = "TEST_STARTUP_METRICS_CHILD"
	if os.Getenv(childEnv) == "" {
		cmd := exec.Command(os.Args[0], "-test.run=^"+t.Name()+"$", "-test.v") // #nosec G204 G702 -- re-runs this test binary
		cmd.Env = append(os.Environ(), childEnv+"=1")
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("child process: %v\n%s", err, out)
		}
		if !bytes.Contains(out, []byte("--- PASS: "+t.Name())) {
			t.Fatalf("child process didn't run the test:\n%s", out)
		}
		return
	}

	bodies := make(chan []byte, 16)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.URL.Path == "/v1/metrics" {
			bodies <- body
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", server.URL)
	t.Setenv("OTEL_EXPORTER_OTLP_COMPRESSION", "none")

	telemetry.Init(context.Background(), "test-service", "test", "test-version")
	defer func() { _ = telemetry.Shutdown(context.Background()) }()

	newEmailService(nil)

	select {
	case body := <-bodies:
		for _, name := range []string{"email.announcement.recipients", "email.notification.recipients"} {
			if !bytes.Contains(body, []byte(name)) {
				t.Errorf("startup export is missing %s", name)
			}
		}
	case <-time.After(10 * time.Second):
		t.Fatal("no metrics exported within 10s of creating the email service")
	}
}
