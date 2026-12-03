# Hookline performance measurements

These are local measurements on one Windows laptop running Docker Desktop. They describe this test setup only and are not production capacity estimates.

## Test conditions

- Host: Intel(R) Core(TM) i7-8550U CPU @ 1.80GHz, 4 cores, 8 logical processors, 17,047,302,144 bytes of physical RAM.
- Docker Desktop: Linux containers, 8 CPUs and 8,262,422,528 bytes of Docker memory; API and worker use Node.js 20.20.2.
- Load generator: Node.js 24.12.0 and autocannon 9.0.0.
- Database and application: the existing Docker Compose PostgreSQL 17 service, API container, and standalone worker container.
- Endpoint count: 1 endpoint in a temporary test project, pointing to the local `scripts/test-receiver.ts` container.
- Request body: 326 bytes of JSON, including a 256-character sample field.
- Connections: 1, pipelining 1, offered rate 1 request per second.
- Warm-up: 5 seconds at the same rate; discarded.
- Measured runs: 3 runs, each configured for 30 seconds. The actual elapsed durations reported by autocannon are listed below.
- Rate limits were unchanged: 100 requests per minute per API key and 300 requests per minute per client IP. No requests were rate-limited.
- The receiver did not receive an endpoint secret, so its optional signature verification was skipped. The worker still sent signed requests; signature verification is covered by the worker test suite.

## Results

Request latency uses the response times emitted by autocannon. Average is the arithmetic mean; percentiles use nearest-rank over the observed responses. End-to-end latency is the time from the event's returned `created_at` to the Docker-timestamped receiver log entry, with nearest-rank p50 and p95.

| Measurement | Run 1 | Run 2 | Run 3 |
| --- | ---: | ---: | ---: |
| Actual duration (seconds) | 30.27 | 30.24 | 30.33 |
| Completed requests | 30 | 30 | 30 |
| Throughput (requests/second) | 1 | 1 | 1 |
| Average request latency (ms) | 34.97238 | 33.38333000000001 | 32.89105 |
| Request latency p50 (ms) | 33.166 | 32.6622 | 31.1405 |
| Request latency p95 (ms) | 52.7265 | 43.3666 | 55.7287 |
| Request latency p99 (ms) | 57.5864 | 62.1089 | 60.7887 |
| HTTP status breakdown | 202: 30 | 202: 30 | 202: 30 |
| HTTP error responses | 0 | 0 | 0 |
| Network errors / timeouts | 0 / 0 | 0 / 0 | 0 / 0 |
| End-to-end deliveries received | 30 / 30 | 30 / 30 | 30 / 30 |
| End-to-end delivery p50 (ms) | 163 | 871 | 709 |
| End-to-end delivery p95 (ms) | 1039 | 1038 | 1017 |

Each run created one delivery per accepted event. All 90 measured events were delivered, and every receiver event ID was matched to its creation timestamp. No 429 responses occurred.

## Cleanup and limits

The test used a unique temporary owner, project, API key, and endpoint; it did not use the seeded demo project. Only records for the temporary load-test owner and project were removed; unrelated existing database records were left untouched. The seeded `Hookline demo` project remained present with its existing 41 events and 82 deliveries. The temporary receiver container was stopped and removed.

The full test API key was held in the load-test process environment and memory and sent only in local API authorization headers; the database stored its hash. No full key, endpoint secret, or signature was printed or written to a file. `autocannon` was added as a development dependency, and the complete dependency audit reported zero vulnerabilities.

The 1 request/second rate was deliberately kept below Hookline's configured API-key limit. This is a low-rate local measurement, not a saturation test or a claim about hosted throughput.
