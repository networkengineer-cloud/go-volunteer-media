package email

import (
	"context"
	"testing"

	"go.opentelemetry.io/otel/attribute"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
)

// TestZeroRecipientCounters_CreatesBothOutcomeSeries checks that the startup
// zero-add creates sent and failed series for each counter, with the
// email.provider value later sends will use, so increase() sees the first
// real failure after a restart.
func TestZeroRecipientCounters_CreatesBothOutcomeSeries(t *testing.T) {
	ctx := context.Background()
	reader := sdkmetric.NewManualReader()
	mp := sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader))
	defer func() { _ = mp.Shutdown(ctx) }()

	meter := mp.Meter("test")
	ann, err := meter.Int64Counter("email.announcement.recipients")
	if err != nil {
		t.Fatal(err)
	}
	notif, err := meter.Int64Counter("email.notification.recipients")
	if err != nil {
		t.Fatal(err)
	}

	zeroRecipientCounters(ctx, "resend", ann, notif)

	var rm metricdata.ResourceMetrics
	if err := reader.Collect(ctx, &rm); err != nil {
		t.Fatalf("collect: %v", err)
	}
	seen := map[string]map[string]int64{}
	for _, sm := range rm.ScopeMetrics {
		for _, m := range sm.Metrics {
			sum, ok := m.Data.(metricdata.Sum[int64])
			if !ok {
				t.Fatalf("%s: unexpected data type %T", m.Name, m.Data)
			}
			seen[m.Name] = map[string]int64{}
			for _, dp := range sum.DataPoints {
				provider, _ := dp.Attributes.Value(attribute.Key("email.provider"))
				outcome, _ := dp.Attributes.Value(attribute.Key("outcome"))
				if provider.AsString() != "resend" {
					t.Errorf("%s: email.provider = %q, want resend", m.Name, provider.AsString())
				}
				seen[m.Name][outcome.AsString()] = dp.Value
			}
		}
	}
	for _, name := range []string{"email.announcement.recipients", "email.notification.recipients"} {
		for _, outcome := range []string{"sent", "failed"} {
			v, ok := seen[name][outcome]
			if !ok {
				t.Errorf("%s outcome=%s: series missing", name, outcome)
			} else if v != 0 {
				t.Errorf("%s outcome=%s: value %d, want 0", name, outcome, v)
			}
		}
	}
}

func TestServiceProviderName(t *testing.T) {
	if got := (&Service{}).providerName(); got != "none" {
		t.Fatalf("nil provider: got %q, want none", got)
	}
}
