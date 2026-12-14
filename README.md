# FlightTracker

A containerized flight-tracking application built with **C# / .NET 10**, **Apache Kafka**, **PostgreSQL**, **SignalR**, **Leaflet**, and **Docker Compose**. It ingests aircraft observations from the OpenSky Network API, stores historical observations, and presents recent aircraft positions on an interactive map.

Docker Compose runs the local stack. Kubernetes manifests in k8s/ support an existing cluster and persistent PostgreSQL setup.

## Features

- Retrieve aircraft state observations from OpenSky at a configured polling interval (default **240 seconds**, which needs OpenSky API credentials; see [OpenSky quota](#opensky-quota)).
- Publish observations to the `flight-observations` Kafka topic.
- Store flight observations in PostgreSQL with source Kafka topic, partition, and offset metadata.
- Prevent duplicate database inserts for the same Kafka record using a unique index and `ON CONFLICT DO NOTHING`.
- Query latest observations, recent aircraft, historical observations, and inferred flight sessions through the HTTP API.
- Display aircraft locations on an interactive **Leaflet** map, with real-time updates via **SignalR**.
- Route invalid JSON messages to a `flight-observations-dlq` topic with their original payload and source metadata.
- Run backend, frontend, Kafka, and PostgreSQL together using Docker Compose.

## Architecture

```mermaid
flowchart LR
    OS[OpenSky Network API] --> P[.NET Producer]
    P -->|flight-observations| K[(Apache Kafka)]
    K --> C[.NET Consumer]
    C -->|save observations| DB[(PostgreSQL)]
    K --> L[API live-stream consumer]
    DB --> A[ASP.NET Core API]
    L --> A
    A -->|HTTP API / SignalR| N[Nginx]
    N --> UI[TypeScript + Leaflet frontend]
    C -->|invalid messages| DLQ[(flight-observations-dlq)]
    N -->|/assistant/| S[Node.js assistant]
    S -->|Validated read queries| A
    S -->|Tool selection| O[Ollama Qwen 2.5 3B]
```

**Processing order:** The consumer writes a valid observation to PostgreSQL before committing its Kafka offset. When parsing fails, it publishes a dead-letter message before committing the original offset. Consequently, processing is **at least once**; duplicate DLQ deliveries remain possible if a crash happens between DLQ publishing and the source-offset commit.

## Technology stack

| Layer | Technology |
| --- | --- |
| Data source | OpenSky Network API |
| Producer / Consumer / API | C# and .NET 10 |
| Messaging | Apache Kafka |
| Database | PostgreSQL 17 and Npgsql |
| Live updates | ASP.NET Core SignalR |
| Frontend | TypeScript, Vite, Leaflet |
| Reverse proxy | Nginx |
| Orchestration | Docker Compose, Kubernetes |
| Tests | xUnit, Testcontainers, Node.js test runner, PowerShell smoke test |

## Repository structure

```text
FlightTracker/
├── compose.yaml
├── Dockerfile.dotnet               # Producer, Consumer and API image (PROJECT build arg)
├── Dockerfile.assistant            # Node.js LLM assistant image
├── .env.example
├── FlightTracker.slnx
├── FlightTracker_smoke_test.ps1
├── database/init/                  # 001 schema, 002-003 indexes
├── frontend/                       # TypeScript + Vite + Leaflet, served by Nginx
│   ├── Dockerfile
│   ├── nginx.conf
│   └── src/                        # main.ts, istanbul-map.ts, flight-regions.ts, istanbul-routes.json
├── k8s/                            # Kubernetes manifests
├── src/
│   ├── FlightTracker.Producer/     # OpenSky -> Kafka
│   ├── FlightTracker.Consumer/     # Kafka -> PostgreSQL (+ DLQ)
│   └── FlightTracker.Api/          # HTTP API + SignalR live stream
├── tests/FlightTracker.Tests/      # xUnit unit tests
├── tests/FlightTracker.IntegrationTests/  # API + PostgreSQL (Testcontainers)
├── .github/workflows/ci.yml        # GitHub Actions CI
└── tools/
    ├── flight-assistant.mjs        # Assistant HTTP server (Ollama tool calling)
    ├── flight-assistant.test.mjs
    └── assistant/                  # Tool definitions, routes, formatting, memory
```

## Prerequisites

- Docker Engine / Docker Desktop with Docker Compose v2.
- Git (to clone and track changes).
- Optional for local development and tests: **.NET 10 SDK**, **Node.js**, and **npm**.

## Quick start

1. Clone the repository and enter the project directory:

   ```bash
   git clone <YOUR_REPOSITORY_URL>
   cd FlightTracker
   ```

2. Copy the example environment file to `.env`:

   **PowerShell:**

   ```powershell
   Copy-Item .env.example .env
   ```

   **Bash:**

   ```bash
   cp .env.example .env
   ```

   Replace all `CHANGE_ME` placeholders in `.env` with private, locally chosen values. **Do not commit `.env`** or paste real passwords into issues, logs, or documentation.

3. Validate and start the Compose services:

   ```bash
   docker compose config --quiet
   docker compose up -d --build
   docker compose ps
   ```

   The `kafka-init` service creates the `flight-observations` and `flight-observations-dlq` topics automatically.

4. Open the app:

   - Frontend: `http://localhost/`
   - Direct API: `http://localhost:5050/`

The Compose configuration binds frontend port **80** and direct API port **5050** on the local machine. The frontend's Nginx proxy forwards /api/ and /hubs/ to the API service and /assistant/ to the assistant service.

Compose health checks gate start-up: the API is healthy once `/readyz` answers (PostgreSQL reachable), the assistant once its `/healthz` answers, and the frontend and producer wait for them. `docker compose ps` shows the health state of each service.

> **External service:** when you select an aircraft, its route (origin and destination) is looked up by callsign from the public [adsbdb](https://www.adsbdb.com/) API. The browser calls `GET /api/routes/{callsign}`; the API queries adsbdb (base URL configurable via `RouteLookup:BaseUrl`) and caches found routes for 1 hour and unknown callsigns for 15 minutes. If adsbdb is unreachable the endpoint returns 502 and the panel shows that the route service is unavailable; the rest of the app is unaffected.

> **Data persistence:** The database uses persistent Docker storage. Do not run `docker compose down -v` unless you intentionally want to delete volume data. PostgreSQL initialization scripts are generally applied on first database initialization, not on each container restart.

## HTTP API

| Endpoint | Purpose |
| --- | --- |
| `GET /api/flights/latest` | Latest known observation per aircraft |
| `GET /api/flights/latest?onlyRecent=true` | Aircraft with recently received observations (the current application uses a roughly 10-minute window) |
| `GET /api/flights/{icao24}/history?limit=100&sessionOnly=false` | Observation history for an aircraft, newest first (`limit` 1-1000). `sessionOnly=true` returns only the most recent session |
| `GET /api/flights/{icao24}/sessions?limit=500&beforeUtc=...` | Grouped flight sessions for an aircraft. `beforeUtc` reads backwards from that time (used by the archive view) |
| `GET /api/flights/archive?fromUtc=...&toUtc=...&limit=500` | Latest observation per aircraft in a UTC time range (at most 7 days, `limit` 1-1000) |
| `/hubs/flights` | SignalR endpoint for live updates |
| `GET /healthz` | Liveness: the API process is running (does not check the database) |
| `GET /readyz` | Readiness: the API can reach PostgreSQL; returns 503 otherwise |

Invalid parameters return 400 with an `error` message. When PostgreSQL is unreachable every query endpoint returns 503 (and 504 on a query timeout) instead of a generic 500.

**Examples:**

```powershell
Invoke-RestMethod 'http://localhost:5050/api/flights/latest?onlyRecent=true'
Invoke-RestMethod 'http://localhost:5050/api/flights/4bc8ce/sessions?limit=500'
Invoke-RestMethod 'http://localhost:5050/api/flights/archive?fromUtc=2026-10-13T21%3A00%3A00Z&toUtc=2026-10-14T21%3A00%3A00Z&limit=1000'
```

## Flight assistant

Support and Flight Assistant use a local Ollama model (default qwen2.5:3b, set OLLAMA_MODEL to change it). The browser calls the same-origin /assistant/support or /assistant/flight proxy. Each turn has two model steps. First the model picks up to three tools; the Node service validates every call against an allowlist and queries the API. Then the model writes a short answer from the returned facts. Every number in that answer must appear in the facts (or the question); otherwise, or if the model fails, the service falls back to a fixed template answer. Source and last-observation lines are always added by the service, not the model. PostgreSQL aggregates historical data and returns at most ten historical example observations per query. For selected aircraft, the browser submits up to twenty sample timestamps and the API retrieves their stored observations.

| Tool | Purpose |
| --- | --- |
| getFlightTrackerHelp | Explain map, archive, assistant, and data-source features |
| getFlightStatistics | Count current aircraft by ground status in the ten-minute position window |
| getFlightByCallsign | Return current observations for a normalized ICAO callsign |
| getIstanbulFlights | Count current airborne aircraft by IST/SAW and estimated direction, with optional airport, city, country, or continent filters |
| getFlightHistory | Query daily range totals, optionally including up to ten recent matching observations |
| compareFlightPeriods | Compare two dates or two date ranges with the same filters |
| getSelectedFlightMeasurements | Summarize altitude, ground speed, or approximate position from the selected aircraft's stored samples |

The last three successful turns are held for up to 30 minutes of inactivity, with a cap of 256 histories in each process. The browser creates a random identifier per page load. Support and Flight Assistant use separate server-side histories. Flight Assistant further scopes history by aircraft and live/archive view. Restarts clear the history. Model requests run one at a time (FLIGHT_ASSISTANT_CONCURRENCY); up to eight more wait in a queue (FLIGHT_ASSISTANT_QUEUE) for at most 20 seconds before the service answers 429. OLLAMA_KEEP_ALIVE (default 30m) keeps the model loaded between questions. GET /healthz reports that the service is running; GET /readyz also checks that Ollama is reachable and the model is pulled. The model has a 4096-token context and a 384-token output budget.

### API endpoints

| Endpoint | Input or output |
| --- | --- |
| GET /api/flights/statistics/current | Current total, airborne, on ground, unknown, and latest position time |
| GET /api/flights/by-callsign/{callsign} | Up to ten matching recent aircraft observations |
| GET /api/routes/{callsign} | Registered route (origin and destination airports) for a callsign, looked up from adsbdb and cached; 404 if unknown, 502 if adsbdb is unreachable |
| POST /api/flights/statistics/istanbul | Counts distinct airborne aircraft for four static callsign lists: istArrivals, istDepartures, sawArrivals, and sawDepartures |
| POST /api/flights/statistics/range | Required from and to as YYYY-MM-DD. Optional callsign, icao24, routeCallsigns, and includeHistory |
| POST /api/flights/statistics/compare | JSON body with first and second range objects. Returns both sets of metrics |
| POST /api/flights/{icao24}/samples | JSON array of up to twenty Unix-millisecond position timestamps |

Dates are inclusive calendar dates in Europe/Istanbul, up to 31 days per range. The database uses an exclusive UTC upper bound at the next local midnight. Aggregate output distinguishes observation rows, distinct ICAO24 aircraft, distinct non-empty normalized callsigns, and estimated sessions. A new session starts after a gap over 15 minutes or a change between known callsigns. Sessions are split inside each queried window before applying callsign and route filters. Unobserved activity and activity outside the window remain unknown. The legacy archive endpoint retains its 1,000-row limit.

Airport filters use the checked-in Istanbul route file, whose routes map callsigns to ordered ICAO pairs. The Node service resolves static filters to a parameterized routeCallsigns list for historical queries. The first airport filter identifies IST/LTFM or SAW/LTFJ. City, country, other airport, and region identify the opposite endpoint. Region codes are EU, AS, AF, NA, SA, OC, and AN. São Paulo, country ISO codes such as TR, and airport codes such as AMS are examples of supported values when matching metadata exists. An empty routeCallsigns array matches no observations.

Airport geography comes from the [OurAirports open dataset](https://ourairports.com/data/). The checked-in snapshot contains airport coordinates, municipality, and country for matched ICAO codes. Position descriptions use the nearest included airport within 25 km when one is available. Otherwise the assistant shows coordinates and reports the lack of nearby place data. FLIGHT_AIRPORT_DATA can point to a vetted JSON replacement with ICAO keys and city, country, lat, and lon fields. Route direction and session counts are observational estimates. Flight operations, landing, takeoff, diversion, and safety decisions require verified operational sources.

### Running the assistant

For host development, run these commands in separate shells from the repository root after the API is available on port 5050.

    ollama pull qwen2.5:3b
    node tools/flight-assistant.mjs
    npm.cmd --prefix frontend run dev

Host defaults are OLLAMA_URL=http://127.0.0.1:11434, OLLAMA_MODEL=qwen2.5:3b, and FLIGHT_API_URL=http://127.0.0.1:5050. FLIGHT_ASSISTANT_BIND and FLIGHT_ASSISTANT_PORT default to 127.0.0.1 and 43127. FLIGHT_ASSISTANT_ORIGINS adds allowed origins for direct loopback use.

Compose connects to the existing Ollama server at http://host.docker.internal:11434 by default. Set OLLAMA_URL in .env for an address reachable from the assistant container. Configure the existing Ollama listener and host firewall if loopback-only binding prevents container access. Keep Ollama on the GPU-enabled host and restrict its listener to trusted network paths. The assistant container does not require GPU access or database credentials.

    docker compose config --quiet
    docker compose up -d --build api assistant frontend

The position timestamp index is installed automatically on new Compose databases. For an existing database, apply the following optional performance change outside a transaction. It creates an index without removing data.

    Get-Content database/init/002_position_time_index.sql | docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U flighttracker -d flighttracker

### Kubernetes

Build and load or publish Dockerfile.dotnet (for the Producer, Consumer and API projects), Dockerfile.assistant and frontend/Dockerfile, then update the image references for the target cluster. The manifests use the same `flighttracker-<service>:local` tags that `docker compose build` produces, so a local cluster that shares the Docker image store (Docker Desktop Kubernetes, or `kind load docker-image`) can use them directly. Create the namespace, the database secret and the PostgreSQL init scripts before applying the manifests:

    kubectl create namespace flighttracker
    kubectl -n flighttracker create secret generic postgres-secret --from-literal=POSTGRES_PASSWORD=<choose-a-password>
    kubectl -n flighttracker create configmap postgres-init --from-file=database/init/
    # Optional, recommended (see "OpenSky quota" below):
    kubectl -n flighttracker create secret generic opensky-secret --from-literal=OPENSKY_CLIENT_ID=<id> --from-literal=OPENSKY_CLIENT_SECRET=<secret>
    kubectl apply -f k8s/

The `kafka-init` Job in k8s/kafka.yaml creates both topics. Configure assistant-config with an Ollama URL reachable from the pod. The supplied network policy permits traffic to the API and to an Ollama pod labeled app=ollama in the flighttracker namespace. Adapt the policy for an explicitly authorized external Ollama address or for the cluster's DNS labels. The assistant Service stays inside the cluster.

## OpenSky quota

OpenSky charges API credits per request: a global `states/all` query costs 4 credits. Anonymous clients get 400 credits per day (one global query about every 15 minutes); a free OpenSky account with an API client gets 4,000 per day, enough for the default 240-second interval. Create an API client on your OpenSky account page and set `OPENSKY_CLIENT_ID` and `OPENSKY_CLIENT_SECRET` in `.env`. The producer obtains OAuth2 tokens automatically, logs the remaining credits, honours `X-Rate-Limit-Retry-After-Seconds` on HTTP 429, and logs a warning at start-up when the configured interval would exceed the daily quota.

To use fewer credits, limit the query area with `OpenSky__BoundingBox__LaMin`, `__LoMin`, `__LaMax` and `__LoMax` (≤25 square degrees cost 1 credit, ≤100 cost 2, ≤400 cost 3). The world map and Istanbul route views then only show aircraft inside that area.

## Data retention

The consumer deletes observations older than `RETENTION_DAYS` (default 30, set `0` to keep everything) once an hour, in batches of 10,000 rows, using an index on `received_at_utc` that it creates automatically if missing.

## Kafka reliability and DLQ

- Main topic: `flight-observations`.
- Dead-letter topic: `flight-observations-dlq`.
- Consumer offsets are committed manually after successful database processing or successful DLQ publication.
- PostgreSQL enforces uniqueness of `(kafka_topic, kafka_partition, kafka_offset)`.
- The consumer retries transient PostgreSQL errors with increasing delays, up to a configured limit.
- Dead-letter records include `sourceTopic`, `sourcePartition`, `sourceOffset`, `originalKey`, `originalValue`, `reason`, and `failedAtUtc`.
- Messages that cannot be stored are also sent to the DLQ instead of blocking the consumer: invalid ICAO24 or coordinates, and permanent PostgreSQL data errors (SQLSTATE 22xxx/23xxx).
- The DLQ helps isolate invalid messages; it is **not** a replacement for monitoring, retention management, or an operator-controlled replay workflow.

Inspect topic and consumer lag:

```powershell
docker compose exec -T kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 --describe --topic flight-observations-dlq
docker compose exec -T kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server kafka:9092 --describe --group flighttracker-postgres-consumer-v2
```

## Tests and builds

**Backend unit tests** (no Docker, Kafka or database needed):

```powershell
dotnet test tests/FlightTracker.Tests
```

**API integration tests** (Docker must be running; nothing else is required):

```powershell
dotnet test tests/FlightTracker.IntegrationTests
```

The integration tests use Testcontainers to start a throwaway PostgreSQL 17 container, apply `database/init/*.sql` exactly as Compose does, load a small known data set (see `TestData.cs`) and run the API in memory against it with `WebApplicationFactory`. They do not touch your Compose database or need the stack to be running. The live Kafka/SignalR consumer is switched off in these tests.

`dotnet test FlightTracker.slnx` runs both projects.

**Frontend smoke tests** (Playwright; no backend needed, the API is mocked in the browser):

```powershell
cd frontend
npx playwright install chromium   # first time only
npm run test:e2e
```

The tests build the frontend, serve it with `vite preview` and check the live map, aircraft panel and route, search, the Istanbul view, the archive tab and the support chat on desktop and mobile viewports.

**Continuous integration:** `.github/workflows/ci.yml` runs on every push to `main` and on pull requests: .NET build, unit tests, integration tests, assistant tests, the frontend type check, build and Playwright smoke tests, and a Compose image build.

**Assistant tests:**

    node --test tools/flight-assistant.test.mjs

**Frontend production build:**

```powershell
npm.cmd --prefix .\frontend run build
```

**Operational smoke test** (PowerShell):

```powershell
powershell -ExecutionPolicy Bypass -File .\FlightTracker_smoke_test.ps1
```

The smoke test reports service and API checks but may print error messages without exiting as a failing test process; use the xUnit results for automated pass/fail and inspect smoke-test output separately.

**Latest observed development verification (2026-12-14):** 37 unit tests and 37 integration tests passed, 11 assistant tests passed, and the Vite production build completed. The system was also manually exercised earlier for consumer restarts, replay of duplicate Kafka offsets, a short PostgreSQL outage, and invalid-JSON delivery to the DLQ. These are recorded observations, not a guarantee for every deployment.

## Development notes

- Never commit real passwords, API keys, `.env`, generated build folders, or backup files.
- The API and frontend may briefly show stale or unavailable information during component outages; check container logs and Kafka lag when diagnosing issues.
- The live map shows **recent** aircraft only; the all-time latest endpoint can include older observations.
- Kafka's console-producer CLI can time out; always inspect delivery logs and downstream offsets before resending a test message.

## Next steps

- Complete repository security and code-cleanup review.
- Verify a fresh installation from documented prerequisites.
- Add Kafka end-to-end tests (producer → consumer → PostgreSQL) with a Kafka Testcontainer.

## Data source

Aircraft observations originate from the [OpenSky Network](https://opensky-network.org/). Availability, rate limits, and data completeness depend on the data provider.
