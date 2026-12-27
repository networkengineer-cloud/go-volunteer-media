# Metrics review: what go-volunteer-media sends to Grafana Cloud

Reference for the metrics the API exports over OTLP (`internal/telemetry`),
what each one is worth, and the dashboard and alerts that use them. Written
from the code on 2026-12-10. The live series counts and usage data are only
visible in Grafana Cloud, so the cost numbers below are estimates; the
"Check it yourself" section shows how to get the real ones.

Files that go with this review:

- `observability/grafana/dashboards/service-overview.json`: the dashboard
- `observability/grafana/alerts/go-volunteer-media.rules.yaml`: the alert rules
- `observability/grafana/alerts/go-volunteer-media.rules.test.yaml`: promtool tests for the rules

## How names and labels look in Grafana

Grafana Cloud converts OTLP to Prometheus names: dots become underscores,
the unit becomes a suffix (`s` → `_seconds`, `By` → `_bytes`, `{recipient}`
is dropped), and counters get `_total`. Resource attributes become labels as
follows:

| Resource attribute | Label | Set by the app? |
| --- | --- | --- |
| `service.name` | `job="go-volunteer-media"` | yes (`OTEL_SERVICE_NAME`, same in dev and prod) |
| `deployment.environment.name` | `deployment_environment_name` (`production` / `development`) | yes (`ENV`) |
| `service.version` | `service_version` (git SHA) | yes |
| `service.instance.id` | `instance` | **no**, see finding 1 |

## Inventory

Series estimates assume about 150 route × method × status combinations are
actually hit (about 156 routes are registered) and one `server_address`.

### Automatic: HTTP server (otelgin v0.69.0, `cmd/api/main.go`)

Labels on all three: `http_request_method`, `http_route` (the Gin route
template, so it stays bounded; `unmatched` for SPA deep links and 404s),
`http_response_status_code`, `url_scheme`, `server_address` (from the Host
header), `server_port`, `network_protocol_name`, `network_protocol_version`.

| Metric | Series (est.) | Verdict | Why |
| --- | --- | --- | --- |
| `http_server_request_duration_seconds` (14 buckets) | ~2,500 | **Keep** | The RED backbone. Every HTTP panel and two alerts use it. Its `_count` is also the request counter. |
| `http_server_request_body_size_bytes` (15 buckets) | ~2,700 | **Drop** | Nothing reads it. Upload sizes are already capped by `MaxRequestBodySize`. |
| `http_server_response_body_size_bytes` (15 buckets) | ~2,700 | **Drop** | Nothing reads it. |
| labels `server_address`, `server_port`, `url_scheme`, `network_protocol_*` | ×1 to ×3 on all of the above | **Drop the labels** | Constant in practice. `server_address` is the one to watch: the custom domain, the `*.azurecontainerapps.io` name and probe traffic each make a separate copy of every HTTP series. |

The two body-size histograms are roughly two thirds of all HTTP series, and
HTTP is most of the total. Dropping them is the single biggest saving.

### Automatic: DB pool (otelgorm v0.3.2 → otelsql `ReportDBStatsMetrics`)

Only registered when telemetry is on (`internal/database/database.go`). No
per-query metric: otelgorm doesn't wrap the driver, so otelsql's
`go.sql.query_timing` is never emitted. Query timing lives in the traces.

| Metric | Verdict | Why |
| --- | --- | --- |
| `go_sql_connections_in_use`, `_idle`, `_open`, `_max_open` | **Keep** | Pool saturation is the most likely cause of slow pages. Used by a dashboard panel and `GVMDBPoolSaturated`. 4 series. |
| `go_sql_connections_wait_count_total` | **Keep** | The signal that requests are queueing. Used by the alert. |
| `go_sql_connections_wait_duration_total` | Keep (cheap) | Nanoseconds, no unit suffix. Not on the dashboard yet. |
| `go_sql_connections_closed_max_idle_total`, `_max_idle_time_total`, `_max_lifetime_total` | Keep (cheap) | Connection churn, useful when tuning `DB_*` pool env vars. 3 series. |

### Custom instruments

| Metric | Labels | Where | Verdict | Why |
| --- | --- | --- | --- | --- |
| `search_mode_count_total` | `mode`, `type` | `handlers/search.go` | **Keep** | Shows whether semantic search is actually serving. 8 series at most. |
| `search_embed_failure_count_total` | none | `handlers/search.go` | **Keep** | Voyage outages degrade search silently; this is the only signal. |
| `search_semantic_candidates` (histogram, 15 default buckets) | `resource` | `handlers/search.go` | Keep for now, **drop after tuning** | A tuning aid for `maxSemanticDistance` (~54 series). Once the threshold settles it has no ongoing use. |
| `email_announcement_recipients_total` | `email_provider`, `outcome` | `email/email.go` | **Keep** | Built after a volunteer silently missed an announcement. Alerted on. |
| `email_notification_recipients_total` | `email_provider`, `outcome` | `email/email.go` | **Keep** | Same for the weekly coverage reminder. Alerted on. |
| `email_resend_batch_per_recipient_fallback_total` | `http_response_status_code` | `email/resend_provider.go` | Keep | Rare and cheap; explains slow announcement sends. |
| `embedding_sweep_heartbeat_total` | none | `embedding/sweep.go` | **Keep** | Liveness of the 60s embedding sweep. Alerted on. |
| `coverage_digest_sweep_heartbeat_total` | none | `handlers/schedule_coverage_digest.go` | **Keep** | Liveness of the 60s coverage-digest sweep. Alerted on. |
| `animals_created_total` | none | `handlers/animal_crud.go` | Keep (cheap) | Product activity, not ops. 1 series. |
| `comments_created_total` | none | `handlers/animal_comment.go` | Keep (cheap) | Same. |
| `target_info` | all resource attributes | SDK | **Keep** | Written on every export, so its absence is the "telemetry stopped" signal (`GVMTelemetryMissing`). |

### Possibly generated by Grafana Cloud itself

If Application Observability is turned on for this stack, Grafana derives
span metrics (`traces_spanmetrics_*`, `traces_service_graph_*`) from the
traces. Traces are sampled at 100%, so these duplicate the HTTP histogram
above. Keep them only if you use the Application Observability screens;
otherwise turn off metrics generation for the service. I couldn't check
whether it's on.

## Findings, most important first

1. **Replicas overwrite each other's metrics.** The app never sets
   `service.instance.id`, so every replica sends identical label sets (prod
   scales to 3 replicas, and two revisions overlap during each deploy).
   Gauges flip between replicas, and counters look like they keep resetting,
   which makes `rate()` and `increase()` wrong. This matters only while more
   than one replica is running. Fix (code change): set `service.instance.id`
   in `buildResource` from `CONTAINER_APP_REPLICA_NAME` or the hostname.
2. **About two thirds of the HTTP series are body-size histograms nobody
   reads.** Drop them with an SDK View in `initMetrics` (code change), or
   with an Adaptive Metrics rule (no code change).
3. **No dashboards or alerts existed in the repo.** This PR adds one
   dashboard and seven alert rules.
4. **The first email failure after a restart may not be visible to
   `increase()`.** The `outcome="failed"` series is only created on the
   first failure, and Prometheus treats a new series' first value as the
   baseline. Fix (code change): call `counter.Add(ctx, 0, ...)` for both
   outcomes when the service starts. Until then, the email alert reliably
   catches the second and later failures.
5. **Gaps** (suggestions only, each a small code change):
   - Go runtime metrics (heap, GC, goroutines) via
     `go.opentelemetry.io/contrib/instrumentation/runtime`. Today a memory
     leak is only visible in Azure's container metrics.
   - Outcome counters for blob uploads (`storage/azure.go`), GroupMe posts
     (`groupme/groupme.go`) and Voyage embedding calls. They have spans but
     no metrics, so you can't alert on a failure rate cheaply.
   - Container restarts, CPU and memory come from Azure Monitor, not OTLP.
     Add the Azure Monitor data source in Grafana if you want them next to
     the app panels.

## Dashboard: `service-overview.json`

One dashboard with an Environment variable read from `target_info`. Rows:
health at a glance (requests/s, 5xx ratio, GET p95, metric exports), HTTP
rate/errors/duration by route, DB connection pool, search, email, and
background sweeps plus content created. Health probes, `/assets` and media
streaming are excluded from the latency panels.

## Alerts: `go-volunteer-media.rules.yaml`

All scoped to `deployment_environment_name="production"`.

| Alert | Fires when | Severity |
| --- | --- | --- |
| `GVMTelemetryMissing` | no `target_info` sample for 10 min (the 2026-12-08 gap was 17 min) | critical |
| `GVMHigh5xxRate` | >5% 5xx over 10 min **and** at least 3 errors, for 5 min; counts a new series' first value, which `increase()` skips | critical |
| `GVMSlowP95Latency` | GET p95 >2s over 10 min with at least 20 requests, for 15 min; only replicas that reported in the last 2 min | warning |
| `GVMDBPoolSaturated` | >10 pool waits in 10 min and in-use ≥90% of max on the same replica, for 10 min | warning |
| `GVMDBPoolWait` | any pool wait in 5 min (earlier warning than `GVMDBPoolSaturated`) | warning |
| `GVMEmbeddingSweepStalled` | heartbeat didn't increase in 15 min | warning |
| `GVMCoverageDigestSweepStalled` | heartbeat didn't increase in 15 min | warning |
| `GVMEmailRecipientFailures` | any announcement or notification recipient failed in 30 min | warning |
| `GVMAuth401Spike` | >10 HTTP 401s in 15 min, for 5 min (log-based, in `go-volunteer-media.loki-rules.yaml`) | warning |

The sweep alerts check "stopped increasing", not "series absent". The SDK
keeps exporting a cumulative counter at its last value after the goroutine
dies, so an absence check would never fire. The email alert fires on any
failure rather than on a ratio, because one missed recipient is exactly the
incident these counters were added for.

Thresholds are starting points for a low-traffic app. Adjust them once you
have a few weeks of data.

## Should you turn on Adaptive Metrics?

**Probably yes, but measure first, and import the dashboard and alerts before
you do.** Adaptive Metrics recommends aggregations for metrics and labels
that no dashboard, rule or query has used in the last 30 days. Today nothing
uses anything, so it would recommend aggregating away everything. Once the
dashboard and alerts are in place, it protects what they use and only trims
the rest. From this review it should find the body-size histograms and the
constant HTTP labels.

My estimate is ~8,000 active series per environment. That's close to the
10k on Grafana Cloud's free tier, especially if dev reports to the same
stack. So it's worth checking:

1. In Explore, against the Grafana Cloud Prometheus data source:
   - total: `count({job="go-volunteer-media"})`
   - per environment: `count by (deployment_environment_name) ({job="go-volunteer-media"})`
   - biggest metrics: `topk(15, count by (__name__) ({job="go-volunteer-media"}))`
   - is `server_address` multiplying series? `count by (server_address) (http_server_request_duration_seconds_count{job="go-volunteer-media"})`
2. Check billable series under *Administration → Cost management* (or the
   Billing/Usage dashboard).
3. Under 5k series: Adaptive Metrics saves little, so leave it off.
4. Near or over the limit: import the dashboard and alerts, wait a few days,
   then open *Adaptive Telemetry → Adaptive Metrics* and apply the
   recommendations for the `http_server_request_body_size_bytes`,
   `http_server_response_body_size_bytes` and `server_address` items. Rules
   can be removed at any time.

Adaptive Metrics fixes the cost but not finding 1 (replica collisions),
which needs the code change. Long term, dropping the histograms with an SDK
View in code is cleaner than an aggregation rule in Grafana.
