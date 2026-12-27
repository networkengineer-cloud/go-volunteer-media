package email

import (
	"context"
	"testing"

	"go.opentelemetry.io/otel/attribute"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
)

// TestConstructors_CreateZeroRecipientSeries checks that every way of
// building a Service creates the sent and failed series for both recipient
// counters at 0, with the email.provider value later sends will use, so
// increase() sees the first real failure after a restart.
func TestConstructors_CreateZeroRecipientSeries(t *testing.T) {
	tests := []struct {
		name         string
		env          map[string]string
		build        func() *Service
		wantProvider string
	}{
		{
			name:         "NewService",
			env:          map[string]string{"EMAIL_ENABLED": "true", "EMAIL_PROVIDER": "resend"},
			build:        func() *Service { return NewService(nil) },
			wantProvider: "resend",
		},
		{
			name:         "NewService with invalid provider",
			env:          map[string]string{"EMAIL_ENABLED": "true", "EMAIL_PROVIDER": "bogus"},
			build:        func() *Service { return NewService(nil) },
			wantProvider: "none",
		},
		{
			name:         "NewServiceWithProvider",
			build:        func() *Service { return NewServiceWithProvider(NewSMTPProvider(), nil) },
			wantProvider: "smtp",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for k, v := range tt.env {
				t.Setenv(k, v)
			}
			reader := useManualReader(t)

			tt.build()

			var rm metricdata.ResourceMetrics
			if err := reader.Collect(context.Background(), &rm); err != nil {
				t.Fatalf("collect: %v", err)
			}
			type series struct{ metric, provider, outcome string }
			got := map[series]int64{}
			for _, sm := range rm.ScopeMetrics {
				for _, m := range sm.Metrics {
					sum, ok := m.Data.(metricdata.Sum[int64])
					if !ok {
						t.Fatalf("%s: unexpected data type %T", m.Name, m.Data)
					}
					for _, dp := range sum.DataPoints {
						provider, _ := dp.Attributes.Value(attribute.Key("email.provider"))
						outcome, _ := dp.Attributes.Value(attribute.Key("outcome"))
						got[series{m.Name, provider.AsString(), outcome.AsString()}] = dp.Value
					}
				}
			}
			for _, name := range []string{"email.announcement.recipients", "email.notification.recipients"} {
				for _, outcome := range []string{"sent", "failed"} {
					s := series{name, tt.wantProvider, outcome}
					if v, ok := got[s]; !ok || v != 0 {
						t.Errorf("%+v = %d (present=%v), want 0", s, v, ok)
					}
				}
			}
			if len(got) != 4 {
				t.Errorf("got %d series, want 4: %v", len(got), got)
			}
		})
	}
}

// useManualReader rebinds the package's recipient counters to a fresh
// MeterProvider for the test. The package-level instruments can't be reused:
// OTel's global package binds them to the first provider only, so later
// otel.SetMeterProvider calls wouldn't reach them.
func useManualReader(t *testing.T) *sdkmetric.ManualReader {
	t.Helper()
	reader := sdkmetric.NewManualReader()
	mp := sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader))
	meter := mp.Meter("test")
	ann, err := meter.Int64Counter("email.announcement.recipients")
	if err != nil {
		t.Fatal(err)
	}
	notif, err := meter.Int64Counter("email.notification.recipients")
	if err != nil {
		t.Fatal(err)
	}
	prevAnn, prevNotif := announcementRecipients, notificationRecipients
	announcementRecipients, notificationRecipients = ann, notif
	t.Cleanup(func() {
		announcementRecipients, notificationRecipients = prevAnn, prevNotif
		_ = mp.Shutdown(context.Background())
	})
	return reader
}
