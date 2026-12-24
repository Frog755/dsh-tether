# DSH Tether (`dsh-native-bridge`) — Host adapter

This package exposes a small HTTP API through a dedicated mobile listener. The listener binds one exact Host address and port; it does not replace or reconfigure the DSH Web server. The DSH `webServer` service is a hard dependency because a separate loopback-only route there bootstraps the pairing code. The required `pairingPepperRef` process environment must be configured before the Host starts. The plugin does not modify either installed DSH profile or use AI-HUB's mobile API.

## M0-A status

Implemented endpoints: `/health` (loopback listener only), `/pair` (phone-facing listener), `/instance`, `/pairing-code/rotate`, `/devices/revoke`, `/sessions`, `/session/new`, `/commands`, `/session/send`, `/session/follow` (SSE), `/session/messages`, `/session/stop`, `/interactions`, `/interactions/respond`, `/question/answer`, `/terminals`, `/terminal/env`, `/terminal/new`, `/terminal/rename`, `/terminal/close`, `/terminal/follow` (SSE), and `/terminal/input`. The loopback-only DSH Web route is `/api/companion/v1/pairing-code` by default. Slash commands call DSH `commands.execute`; unknown commands return 404 and never become model prompts.

The Host tests cover loopback and private-interface TLS listeners, pin reporting, invalid certificate/key pairs, the DSH Web pairing-code route, persisted code expiry, one-use/idempotent pairing, credential-write conflicts/rollback, revocation, request cancellation, stable error codes, command dispatch, SSE disconnect cleanup, oversized SSE frame rejection, backpressure drain timeout, approval/question waterfall replies, and M0-C PTY terminal routes (availability, ownership, lifecycle, input sequencing, and revoke cleanup). Contract tests cover DSH `0.2.2-rc.3` and `0.3.0-rc.4` (including `terminalController`).

M0-B and M0-C Host routes are implemented; native Android app lives in `../app/` (React Native + Expo TypeScript). A full real-device TLS client flow, Android SDK APK build, and OS notification/Doze tests remain to be verified on device.

## Install and compose

The local bundle package is `host-plugin/`; add it to a DSH profile's bundle composition only after reviewing that profile's package and patch stack. Existing AI-HUB configuration is a separate Loader row and remains independent. Each DSH profile runs its own Host API listener, with its own `instanceId`, port, and pairing store.

## Configuration

- `instanceId`: stable per-profile identifier; generated once and persisted with device grants when empty.
- `listenHost`: one exact local IPv4 or IPv6 address. Use the Host's EasyTier virtual IP for phone access.
- `listenPort`: dedicated mobile API port; choose a different port for each DSH profile.
- `tlsCertFile` and `tlsKeyFile`: required together for a non-loopback listener. The app must pin the certificate fingerprint returned by `/pair` against the actual TLS peer certificate.
- `pairingCode`: optional eight-digit initial code. An empty value generates a code retrievable from the DSH Web server's loopback route.
- `pairingNonce` (request field for `POST /pair`): required 43-character base64url encoding of 32 client-generated random bytes. Keep it with the entered pairing code until pairing is confirmed; retrying the same code + nonce + device name returns the same device token after a lost response.
- `pairingPepperRef`: required process-environment credential reference; default `DSH_NATIVE_BRIDGE_PAIRING_PEPPER`. Set it to a stable 64-character hex string encoding 32 random bytes before starting each Host process. For example, generate a value with `openssl rand -hex 32`, then place it in the service manager environment for that DSH profile. Keep the value outside the DSH credentials record file and stable across restarts; a pepper change makes the bridge fail closed until the original value is restored.
- `pairingCodeTtlMs`: 30,000–600,000 ms; default 300,000. The current code expiry and a peppered HMAC are persisted; the raw pairing code is never persisted, logged, or exposed on the dedicated phone listener. HMAC prevents a pairing-record-only copy from directly testing the small code space; it does not protect a full process-environment/credential backup that also contains the pepper. Consumed-code hashes are retained without a fixed count cap, including SHA-256 legacy hashes while migrating v1 records.
- `routePrefix`: default `/api/companion/v1`, used by both the dedicated API and the DSH Web pairing-code route.

To retrieve the pairing code, make a loopback request on the Ubuntu Host using the actual DSH Web port:

```sh
curl --fail --silent --show-error 'http://127.0.0.1:<DSH_WEB_PORT>/api/companion/v1/pairing-code'
```

If the DSH Web listener uses HTTPS, configure curl to verify its certificate. The fingerprint returned by the bridge is for the dedicated mobile listener certificate, not the DSH Web listener certificate. Pairing commits before the HTTP response is sent; if the response is lost, retry the same `POST /pair` with the original pairing code, same pairing nonce, and same device name. The Host returns the same deterministic device token without storing the raw token or allowing a different nonce to reuse the consumed code. Existing version-1 pairing records are migrated on first successful startup: legacy SHA-256 consumed-code hashes remain deny-listed, old active-code expiry is retained, and the record is rewritten with the new scheme marker.

## HTTP API v0.1

The phone-facing API binds to the configured `listenHost` and `listenPort`. Except `/health` on loopback, requests require `Authorization: Bearer <deviceToken>`. Non-loopback access requires TLS and a private overlay source address.

- `GET /health`: loopback listener health check; hidden on non-loopback listeners.
- `POST /pair`: exchange a one-use pairing code plus a client-generated `pairingNonce` for a device token and the mobile listener certificate pin; the same triple is idempotently retryable.
- `GET /instance`: read the instance ID and paired-device inventory without token hashes.
- `POST /pairing-code/rotate`: a paired device requests a fresh code for another phone.
- `POST /devices/revoke`: revoke the caller's device; later requests fail authentication.
- `GET /sessions`: list visible DSH Session summary rows.
- `POST /session/new`: create a DSH Session; accepts optional client-selected `sessionId` (retry identity), `cwd`, and `agentPreset` fields.
- `GET /commands?sessionId=...`: list effective Session commands, preserving optional `definitionId` identity.
- `POST /session/send`: accept exactly one text block; slash commands use `commands.execute` and return `commandId`, other text uses `sessionController.prompt` with a returned `requestId`. Supply an optional UUID `requestId` to deduplicate retries; the Host namespaces it by paired device ID. Omitted values are generated by the Host.
- `GET /session/follow?sessionId=...&maxMessages=...`: SSE stream; begins with a DSH opening snapshot/cursor, then durable Session events and assistant-stream frames. Closing the HTTP connection aborts `sessionController.follow`; a frame over 2 MiB or sustained 5-second write backpressure closes the stream so the DSH listener buffer is released.
- `GET /session/messages?sessionId=...&throughSeq=...&beforeSeq=...&maxMessages=...`: read one bounded backwards page at a fixed inclusive log cut. Clients can backfill from the snapshot cursor while following live events.
- `POST /session/stop`: request cancellation of the active DSH turn.
- `GET /interactions?sessionId=...`: poll currently open mobile approval/question requests while following the Session.
- `POST /interactions/respond`: answer one open approval or question request; the first response claims it. If the mobile stream disconnects, the bridge delegates to the next DSH answerer.
- `POST /question/answer`: answer a timed question that DSH marks `continued`, through `userQuestions.answer(agent, callId, answer)`.
- `GET /terminals?sessionId=...`: list retained Session-owned PTY terminals.
- `GET /terminal/env?sessionId=...`: read terminal limits and available shells for the Session.
- `POST /terminal/new`: create an idempotent PTY terminal (`sessionId`, optional `terminalId`, `cols`, `rows`, `shellPath`).
- `POST /terminal/rename`: rename an existing terminal (`sessionId`, `terminalId`, `title`).
- `POST /terminal/close`: close a terminal and terminate its process group.
- `GET /terminal/follow?sessionId=...&terminalId=...`: SSE stream starting with `attached` (`attachmentId`), then `snapshot`, `output`, `state`, and `ack` frames; disconnecting or revoking the device closes the input uplink without killing the shell.
- `POST /terminal/input`: send `write` or `resize` commands bound to the caller's `attachmentId` with Host-assigned monotonic `sequence`.

The DSH Web server separately exposes `GET /api/companion/v1/pairing-code` by default. It accepts requests from loopback only; the dedicated phone listener returns 404 for this path.

Common success shape: `{ "ok": true, ... }`; failure shape: `{ "ok": false, "error": { "code": "...", "message": "..." } }`. Device tokens are stored only as SHA-256 hashes. The native app must verify the actual TLS peer certificate against the pin received during pairing.

## M0-A local verification

```sh
npm test
npm run test:host
DSH_022_STAGE=/path/to/dsh-0.2.2-stage DSH_030_STAGE=/path/to/dsh-0.3.0-stage npm run test:contracts
```

Host integration tests need the two DSH stages' `@deepseek-ai` package directory temporarily resolvable from `host-plugin/node_modules`. The test setup must remove its temporary symlink afterward.
