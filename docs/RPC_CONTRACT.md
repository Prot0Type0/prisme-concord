# Concord Embedded JSON-RPC 2.0 Contract (`libconcord.so`)

This document specifies the exact JSON-RPC 2.0 wire protocol, streaming semantics, and method schemas exposed by the embedded Android Concord core (`third_party/concord`, commit `fcd534e1`).

All definitions are verified directly against:
- `third_party/concord/schema/api.json` (protocol version `1`)
- `third_party/concord/crates/rpc/src/{envelope.rs, session.rs, pump.rs}`
- `third_party/concord/crates/api/src/control/{lifecycle.rs, config.rs, compose.rs, tun.rs, proxy.rs, network.rs, mitm.rs}`
- `third_party/concord/bins/android/src/{abi.rs, core.rs, platform.rs}`

---

## 1. Transport, Framing, and Limits

Messages travel over an in-process session opened with `concord_open_callback()` and written with `concord_send()` (see `android/app/src/main/cpp/concord_abi.h`). Each `concord_send()` / `deliver()` call carries exactly **one complete UTF-8 JSON-RPC 2.0 message** (no length prefix or newline delimiter).

| Limit | Value | Notes |
| --- | --- | --- |
| Protocol version | `1` | Negotiated in `core.hello` |
| `maxMessage` | `67,108,864` (64 MiB) | Oversized requests are not copied; core replies `payload_too_large` (`id: null`) |
| `maxReply` | `1,073,741,824` (1 GiB) | Oversized replies return `payload_too_large` |
| `maxBatchBytes` | `51,200` (50 KiB) | Default max bytes per `$/event` batch |
| `defaultCredit` | `4` | Initial stream batch credits before client must send `$/credit` |
| `defaultBatchMs` | `16` | Default stream batching coalesce window (ms) |
| `MAX_INFLIGHT` | `200` | Max concurrent admitted requests/streams per session |

### Session Separation Recommendation (Android)
Open **two independent sessions** via `concord_open_callback()`:
1. **Native Control Session (`ConcordCore.kt`)**: handles `core.hello`, `core.init`, `config.apply`, `tun.start/stop`, `network.update`, `core.setPressure`, `engine.state`.
2. **WebView UI Session (`PrismeConcordBridge.kt`)**: initialized with `core.hello` by Kotlin and forwarded to JS (`sendRpc`). On WebView reload/destroy, call `concord_close(uiSession)` and open a fresh session to avoid request ID collisions (`still_in_flight`) and leaked subscriptions.

---

## 2. Session Handshake, Streams, Flow Control, and Cancellation

### 2.1 Mandatory First Call: `core.hello`
Every new session **must** call `core.hello` before any other method. Any call before `core.hello` fails with error code `-32012` (`data: {"kind":"conflict","state":"hello_required"}`).

### 2.2 Stream Subscription Lifecycle (`kind: "stream"`)
Stream methods (`engine.state`, `proxy.watch`, `traffic.watch`, `connection.watch`, `delay.run`, `log.watch`, `events.watch`) accept optional common stream fields alongside method-specific params:
- `credit?: uint32` (default `4`): initial number of `$/event` batches the core may send before waiting for `$/credit`.
- `maxBatchMs?: uint32` (default `16`): batch coalesce window in milliseconds.
- `maxBatchBytes?: uint32` (default `51200`, clamped to `1..=51200`): flush threshold in bytes.

**Initial response** to request `id`:
```json
// Methods with a non-empty snapshot (engine.state, proxy.watch, traffic.watch, connection.watch):
{"jsonrpc":"2.0","id":10,"result":{"sub":1,"snapshot":{...}}}

// Methods with Empty snapshot (delay.run, log.watch, events.watch):
{"jsonrpc":"2.0","id":11,"result":{"sub":2}}
```

**Event notification** (`$/event`):
```json
{
  "jsonrpc": "2.0",
  "method": "$/event",
  "params": {
    "sub": 1,
    "seq": 1,
    "data": [ /* array of method event objects */ ],
    "dropped": 2 // omitted when 0
  }
}
```

**Resync notification** (for `policy: "resync"` streams when consumer falls too far behind):
```json
{
  "jsonrpc": "2.0",
  "method": "$/event",
  "params": {"sub": 1, "seq": 42, "resync": true}
}
```
> When `resync: true` arrives, the server **terminates that subscription immediately**. The client must re-invoke the `*.watch` method to obtain a fresh snapshot and new `sub`.

**Credit refill notification (`$/credit`, client -> core)**:
Each non-empty `$/event` batch consumes 1 credit. Clients **must** send `$/credit` periodically (e.g. after consuming each batch or when half consumed), or the stream pauses once credit hits 0:
```json
{"jsonrpc":"2.0","method":"$/credit","params":{"sub":1,"n":4}}
```

**Cancellation & Unsubscribe (`$/cancel`, client -> core)**:
There is **no `$/unsubscribe` method**. A stream keeps its originating request `id` admitted for its entire lifetime.
- Do **not** reuse a request `id` while its stream is active (reusing an in-flight `id` produces `-32600` with `id: null`).
- To cancel any unary request OR stop an active stream, send `$/cancel` with the **request `id`** (not `sub`):
```json
{"jsonrpc":"2.0","method":"$/cancel","params":{"id":10}}
```

---

## 3. Error Format

Failed requests return standard JSON-RPC 2.0 error responses with a stable machine-readable `error.data.kind`:

```json
{
  "jsonrpc": "2.0",
  "id": 5,
  "error": {
    "code": -32010,
    "message": "group Proxy not found",
    "data": { "kind": "not_found", "entity": "group", "name": "Proxy" }
  }
}
```

| `data.kind` | `code` | Extra `data` fields |
| --- | --- | --- |
| `invalid_params` | `-32602` (or `-32700` parse / `-32600` invalid request) | `path?: string` |
| `unsupported` | `-32601` | `method?: string`, `capability?: string` |
| `not_found` | `-32010` | `entity: string`, `name: string` |
| `rejected` | `-32011` | `issues?: Issue[]`, `fellBack?: boolean`, `reason?: string` |
| `conflict` | `-32012` | `state?: string` (e.g. `"hello_required"`, `"created"`, `"initialized"`, `"not_selectable"`) |
| `cancelled` | `-32014` | — |
| `timeout` | `-32015` | `after?: uint64` |
| `unavailable` | `-32016` | `target?: string` |
| `payload_too_large` | `-32017` | `limit: uint64` |
| `internal` | `-32603` | — |

`Issue`: `{ path?: string, line?: number, column?: number, message: string }`.

---

## 4. Method Reference

Execution semantics (`exec`):
- `inline`: executes immediately on session read loop (stream subscriptions, `core.hello`).
- `serial`: serialized in FIFO order per session (lifecycle, config, TUN, `network.update`).
- `concurrent`: runs concurrently on Tokio tasks (queries, delay tests, stats, `proxy.select`).

### 4.1 Core & Lifecycle

#### `core.hello` (`rpc` / `inline`)
- **Params (`HelloParams`)**:
  ```json
  {
    "protocol": { "min": 1, "max": 1 },
    "client": { "name": "prisme-concord", "version": "0.1.0" },
    "capabilities": [] // optional; ["debug"] unlocks debug methods on debug builds
  }
  ```
- **Result (`HelloResult`)**:
  ```json
  {
    "protocol": 1,
    "server": { "implementation": "concord", "version": "...", "build": "..." },
    "platform": {
      "os": "android",
      "privileged": false,
      "capabilities": ["tun.inherited", "host.protect", "host.resolveUid"]
    },
    "limits": { "maxMessage": 67108864, "maxBatchBytes": 51200 },
    "methods": ["core.hello", "..."],
    "features": { "mitm": true, "ech": true, "systemStack": false },
    "engine": { "state": "created", "kind": null, "faults": [] }
  }
  ```

#### `core.init` (`unary` / `serial`)
Initializes the engine home directory and Android API level. Must run before `config.apply` or `tun.start`.
- **Params (`CoreInitParams`)**:
  ```json
  {
    "home": "/data/user/0/dev.prisme.concord/files/concord", // required, non-empty
    "sdkInt": 35 // optional int32; Android API >= 29 uses host.resolve_uid, < 29 uses /proc/net
  }
  ```
- **Result**: `{}` (`Empty`)

#### `core.stats` (`unary` / `concurrent`)
- **Params (`CoreStatsParams`)**: `{ "view"?: "summary" | "detail" | null }` (omitted returns lightweight base stats; `"summary"` / `"detail"` include extended memory/pool stats).
- **Result (`CoreStats`)**:
  ```ts
  {
    rss: number; // uint64 bytes
    process?: {
      rssAnonBytes?: number; rssFileBytes?: number; rssShmemBytes?: number;
      physicalFootprintBytes?: number; privateCommitBytes?: number;
      nativeHeapInUseBytes?: number; nativeHeapReservedBytes?: number;
    };
    geo?: { ipSourceBytes?: number; asnSourceBytes?: number; siteEstimatedBytes?: number; siteCount?: number };
    mitm?: { captureBytes?: Budget; bodyBytes?: Budget; cachedLeafCount?: number; cachedLeafDerBytes?: number };
    scripts?: { quickJsSlots: Budget; quickJsBytes: Budget; jqSlots: Budget; jqTreeBytes: Budget };
    connections?: {
      open: number; udpFlows: number; natSlots: number;
      recordEstimatedBytes?: number; udpStateEstimatedBytes?: number;
    };
    dns?: {
      mainCache: Budget; cacheEntries?: number; cacheStorageEstimatedBytes?: number;
      fakeIpV4?: Budget; fakeIpV6?: Budget; fakeIpStorageEstimatedBytes?: number;
    };
    rules?: {
      mainTableBytes: number; mainCount?: number;
      programEstimatedBytes?: number; providerEstimatedBytes?: number; providerCount?: number;
    };
    sharedIdleBytes?: number;
    tailscale?: { goBytes: number };
    tun?: {
      rxPackets: number; rxDropped: number; txErrors: number;
      tcpAccepted: number; tcpRefused: number; tcpActive: number;
      udpPackets: number; udpReplies: number; udpOversize: number;
      udpSessions: number; dnsHijacked: number; icmpEcho: number;
    };
    runtime?: { workers: number; aliveTasks: number; globalQueueDepth: number };
  }
  // Budget = { used: number, limit: number }
  ```

#### `core.setPressure` (`unary` / `concurrent`)
Notifies Concord of host memory pressure (wired to Android `ComponentCallbacks2.onTrimMemory`).
- **Params (`SetPressureParams`)**: `{ "level": 0 | 1 | 2 | 3 }` (clamped internally to `0..=3`).
  - `0`: normal (does not prematurely clear a higher active hold; holds auto-expire after 60 s).
  - `1`: light pressure (MITM pressure 1; buffer pools unaffected).
  - `2`: warning (`MemoryPressure::Warning`, triggers immediate shared pool release + allocator trim + watchdog notification).
  - `3`: critical (`MemoryPressure::Critical`, aggressive pool/allocator release + watchdog notification).
  - Suggested Android mapping: `UI_HIDDEN` / `RUNNING_MODERATE` -> `1`; `RUNNING_LOW` / `BACKGROUND` / `MODERATE` -> `2`; `RUNNING_CRITICAL` / `COMPLETE` -> `3`.
- **Result**: `{}` (`Empty`)

#### `core.releaseMemory` (`unary` / `concurrent`)
Immediately drops shared packet/stream/TUN buffer pools and trims allocator free pages.
- **Params**: `{}`
- **Result**: `{}`

#### `core.lastWarnings` (`unary` / `concurrent`)
Returns non-fatal configuration warnings for the active config (re-query after `resourceUpdate` with `phase: "updated"` for updated proxy-provider warnings).
- **Params**: `{}`
- **Result (`WarningList`)**:
  ```ts
  {
    warnings: Array<{
      level: string;
      code?: string | null;       // e.g. "unknown_key"
      path: string;
      message: string;
      key?: string | null;
      subject?: { kind: "node" | "listener" | string; name: string } | null;
    }>
  }
  ```

#### `core.capabilities` (`unary` / `concurrent`)
- **Params**: `{}`
- **Result (`Capabilities`)**: `{ implementation, version, proxyTypes: string[], transports: string[], ruleTypes: string[], ssPlugins: string[], congestionControllers: string[], features: { mitm, ech, systemStack } }`

---

### 4.2 Configuration

#### `config.apply` (`unary` / `serial`)
Loads and activates a profile. Requires `core.init`.
- **Params (`ConfigApplyParams`)**: `{ "source": ApplySource }` where `ApplySource` is an externally tagged one-of object:
  1. **Whole YAML file** (most common on Android):
     ```json
     {
       "source": {
         "whole": {
           "path": "/data/user/0/dev.prisme.concord/files/profiles/active.yaml",
           "selection": { "Proxy": "Node-A" },
           "options": {
             "testUrl": "https://www.gstatic.com/generate_204",
             "skipCertVerify": false,
             "delayTestTimeout": 5000,
             "mitmCapture": false
           },
           "host": {
             "externalController": null,
             "secret": null
           }
         }
       }
     }
     ```
     *(Only `path` is required inside `whole`; `selection`, `options`, `host`, `tailscaleInbound` are optional.)*
  2. **Compose recipe**:
     ```json
     {
       "source": {
         "compose": {
           "compose": {
             "source": { "path": "base.yaml", "inbounds": true, "system": true },
             "script": null,
             "patch": [],
             "providers": null,
             "host-effects": true
           },
           "selection": {},
           "options": {}
         }
       }
     }
     ```
     *(Note the nested key: `source.compose.compose` holds the kebab-case `Recipe` object.)*
  3. **Fallback empty profile**: `{ "source": { "fallback": { "reason": "user reset" } } }`
  4. **Replay last accepted apply**: `{ "source": { "replay": { "platform": { ... }, "legacy": null } } }`
- **Result (`ConfigApplyResult`)**:
  ```ts
  {
    warnings: Warning[];
    compose?: { inbounds: number; removed: string[]; hostEffects: string[]; unresolved: string[] } | null;
    digest?: string | null; // SHA-256 hex of saved profile
  }
  ```
- **Error note**: Invalid profiles return `rejected` (`-32011`) with `data.issues` and `data.fellBack`.

#### `config.compose` (`unary` / `serial`)
Partially updates the active compose recipe without re-sending unmodified fields (requires a recipe-backed profile from `config.apply` with `source.compose`, or sets/updates the active recipe fields).
- **Params (`ConfigComposeParams`)**:
  ```json
  {
    "compose": {
      "source": { "path": "base.yaml", "inbounds": true, "system": true },
      "script": null,
      "patch": [
        { "op": "replace", "path": "/ipv6", "value": true },
        { "op": "merge", "path": "/dns", "value": { "enhanced-mode": "fake-ip" } },
        { "op": "prepend", "path": "/rules", "value": ["DOMAIN-SUFFIX,example.org,DIRECT"] },
        { "op": "append", "path": "/mitm/modules", "value": [{ "name": "demo-mod", "text": "...", "enabled": true }] },
        { "op": "fill", "path": "/log-level" },
        { "op": "delete", "path": "/experimental/legacy-key", "if": { "path": "/mode", "is-not": "direct" } }
      ],
      "providers": null,
      "host-effects": true
    },
    "selection": {},
    "options": {},
    "host": null,
    "tailscaleInbound": null
  }
  ```
- **Exact `WireEntry` Patch Schema** (`crates/config/src/compose/entry.rs`, `deny_unknown_fields`):
  > **IMPORTANT**: Concord uses its own 6-operator vocabulary over RFC 6901 JSON Pointers (`path` starts with `/` or `""` for root). Standard RFC 6902 `"add"` and `"remove"` are **NOT valid** and will be rejected!
  - `op` (required, kebab-case):
    - `"replace"` — sets value at `path` (creates intermediate objects as needed). **Requires `value`**.
    - `"merge"` — deep-merges an object `value` into the mapping at `path`. **Requires object `value`**.
    - `"delete"` — removes key or array element at `path`. **Must NOT include `value`** (error: `"delete takes no value"`).
    - `"fill"` — populates Concord's built-in default at `path` only if absent (preserves explicit `null`). **Must NOT include `value`** (error: `"fill takes no value"`).
    - `"prepend"` — prepends array items to the list at `path` (converts null/scalar to list). **Requires array `value`**.
    - `"append"` — appends array items to the list at `path`. **Requires array `value`**.
  - `path` (required): RFC 6901 JSON Pointer (`""` for root mapping, `"/rules"`, `"/dns/nameserver"`, `"/mitm/modules"`, etc.).
  - `value`: present iff `op` is `"replace"`, `"merge"`, `"prepend"`, or `"append"`.
  - `if` (optional conditional guard): `{ "path": "<RFC 6901 pointer>", "is": <any> }` OR `{ "path": "<RFC 6901 pointer>", "is-not": <any> }` (exactly one of `"is"` or `"is-not"` must be set; missing target compares as `null`).
- **Attaching MITM Modules via `config.compose` / `config.apply` (`source.compose`)**:
  Yes — patch `"/mitm/enable"` (`op: "replace"`, `value: true`) and `"/mitm/modules"` (`op: "append"` or `"replace"`) using `ModuleSpec` items (kebab-case):
  ```ts
  type ModuleSpec = {
    name: string;                        // Unique module name
    path?: string;                       // File path relative to <home>/mitm
    text?: string;                       // Inline Surge/Loon/QX/Stash module text (alternative to path)
    arguments?: Record<string, string>;  // User argument overrides
    attachments?: Record<string, string>;// Relative attachment name -> filename in <home>/mitm/resources
    enabled?: boolean;                   // Default true; false keeps cached files without applying rules
  }
  ```
  Optional companion keys under `/mitm`: `/mitm/module-policy` (`Record<string, string>` mapping module policy names to outbounds), `/mitm/module-language` (e.g. `"zh-Hans"`), `/mitm/decrypt-tls` (`boolean`), `/mitm/ca-fingerprint` (`string`).
- **Result**: `ConfigApplyResult` (`{ warnings, compose?: { inbounds, removed, hostEffects, unresolved }, digest? }`).

#### `config.patch` (`unary` / `serial`)
Hot-patches runtime general settings without reloading the full profile. Requires an applied config. Omitted fields keep their current values.
- **Complete Modifiable Key Mapping (`ConfigPatchParams`, camelCase wire keys -> YAML equivalents)**:
  | RPC Field (`config.patch`) | Type | Clash / Concord YAML Key | Notes |
  | --- | --- | --- | --- |
  | `mode` | `"rule" \| "global" \| "direct"` | `mode` | Live hot-switch without restart |
  | `allowLan` | `boolean` | `allow-lan` | Allow LAN clients on proxy listeners |
  | `bindAddress` | `string` | `bind-address` | `"*"` binds all; effective when `allowLan` is true |
  | `mixedPort` | `uint16` | `mixed-port` | `0` disables mixed listener |
  | `lanAllowedIps` | `string[]` | `lan-allowed-ips` | CIDR prefixes admitted to LAN listeners |
  | `lanDisallowedIps` | `string[]` | `lan-disallowed-ips` | CIDR prefixes refused on LAN listeners |
  | `ipv6` | `boolean` | `ipv6` | Enable/disable IPv6 DNS & outbound dialing |
  | `logLevel` | `"debug" \| "info" \| "warning" \| "error" \| "silent"` | `log-level` | Updates global log gate immediately |
  | `findProcessMode` | `"always" \| "strict" \| "off"` | `find-process-mode` | Process/UID owner lookup mode |
  | `unifiedDelay` | `boolean` | `unified-delay` | Use two-request unified latency measurement |
  | `tcpConcurrent` | `boolean` | `tcp-concurrent` | Happy-eyeballs concurrent IP dialing |
  | `authentication` | `string[]` | `authentication` | Each entry must contain `:` (`"user:password"`) |
  | `hostCredential` | `string` | — (host-only) | Loopback `"user:password"` bypassing auth & MITM; empty clears |
  | `externalController` | `string` | `external-controller` | Empty string closes REST controller |
  | `secret` | `string` | `secret` | External controller bearer secret |
  | `externalControllerCors` | `{ allowOrigins?: string[], allowPrivateNetwork?: boolean }` | `external-controller-cors` | CORS policy for external controller |
  | `geoAutoUpdate` | `boolean` | `geo-auto-update` | Periodic GeoDB refresh |
  | `geoUpdateInterval` | `uint32` | `geo-update-interval` | Update interval in hours |
  | `geoxUrl` | `Record<"mmdb" \| "asn" \| "geosite", string>` | `geox-url` | Lowercase keys only (`mmdb`, `asn`, `geosite`) |
  | `tun` | `{ enable: boolean, device?: string, autoRoute?: boolean }` | `tun` | Desktop/core-owned TUN only (Android uses `tun.start/stop`) |
  | `options` | `Options` | — (host runtime options) | `testUrl`, `skipCertVerify`, `delayTestTimeout` (ms), `mitmCapture`, `mitmTrustedCa`, `memoryWatchdog`, `memoryLimit` (bytes), `memorySafetyMargin` (bytes), `memoryReportOnly` |
- **Result (`ChangeSeq`)**: `{ "seq": number }`

#### `geo.update` (`unary` / `concurrent`)
Triggers an asynchronous background update of a Geo database file.
- **Params (`GeoUpdateParams`)**:
  ```json
  { "type": "MMDB" }
  ```
  - `type` (required, **exact UPPERCASE match**): `"MMDB"` | `"ASN"` | `"GEOSITE"`. *(Unlike `geoxUrl` keys which are lowercase, `geo.update` rejects lowercase strings!)*
- **Result**: `{}` (`Empty`). Progress and completion (`updating` / `updated` / `unchanged` / `failed`) are delivered on `events.watch` as `resourceUpdate` with `kind: "geo"`.
- **Errors**: `invalid_params` / `not_found` for unknown type; `conflict` if an update for that Geo file is already running.

#### `config.validate` (`unary` / `concurrent`)
Validates a profile file without applying it.
- **Params (`ConfigValidateParams`)**: `{ "profile": { "path": "<file path>" } }`
- **Result (`ConfigValidateResult`)**: `{ "issues": Issue[] }` (empty array = valid).

#### `config.general` (`unary` / `concurrent`)
Returns the active general settings, current `mode`, `tun` state, `selections` map, `seq`, and `fellBack` flag.
- **Params**: `{}`
- **Result**: `GeneralState`

---

### 4.3 Engine & TUN

#### `engine.start` / `engine.stop` (`unary` / `serial`)
Starts or stops configured proxy listeners (mixed/HTTP/SOCKS/etc.). Requires `core.init`.
- **Params**: `{}`
- **Result**: `{}`
- *Note*: Calling `tun.start` with an inherited Android fd also transitions the engine to `running` if not already running.

#### `engine.state` (`stream` / `inline`, policy: `latest`)
- **Params (`EngineStateParams`)**: `{ credit?, maxBatchMs?, maxBatchBytes? }`
- **Snapshot & Event (`EngineStatus`)**:
  ```ts
  {
    state: "created" | "initialized" | "configured" | "running" | "failed";
    kind?: string | null; // failure kind when state === "failed"
    faults?: Array<{
      service: "mixed" | "http" | "socks" | "redir" | "tproxy" | "tun" | "dns" | "mesh" | "listener";
      name?: string;
      address?: string;
      reason: "address_in_use" | "address_not_available" | "permission_denied" | "other";
      message: string;
    }>;
  }
  ```

#### `tun.start` (`unary` / `serial`)
Starts the userspace TUN stack. On Android (`tun.inherited` capability), always use `source.kind = "inherited"` with a handle from `concord_adopt_fd(fd)`.
- **Params (`TunStartParams`)**:
  ```json
  {
    "source": { "kind": "inherited", "handle": 1 },
    "mtu": 1500,
    "address": ["172.19.0.1/30"],
    "dns": ["172.19.0.2"],
    "congestionController": null
  }
  ```
  *(Handles are single-use: calling `tun.start` twice with the same handle returns `not_found` `-32010`.)*
- **Result**: `{}` (`Empty`)

#### `tun.stop` (`unary` / `serial`)
Stops the VPN TUN stack and clears any unused adopted file descriptors.
- **Params**: `{}`
- **Result**: `{}`

---

### 4.4 Proxies & Delay Testing

#### `proxy.groups` (`unary` / `concurrent`)
- **Params**: `{}`
- **Result (`ProxyGroups`)**:
  ```ts
  {
    order: string[]; // Group names in display order ("GLOBAL" first)
    groups: Array<{
      name: string;
      type: string;          // e.g. "Selector", "URLTest", "Fallback", "LoadBalance", "Relay"
      now?: string | null;   // Current selected node; absent for LoadBalance
      all?: string[] | null; // Member names
      testUrl: string;
      expectedStatus?: string | null;
      fixed?: string | null;
      hidden: boolean;
      icon: string;
      emptyFallback: string;
    }>;
    nodes: Array<{
      name: string;
      type: string;          // e.g. "Vless", "Shadowsocks", "Hysteria2", "Direct", "Reject"
      provider?: string | null;
    }>;
  }
  ```

#### `proxy.select` (`unary` / `concurrent`)
- **Params (`ProxySelectParams`)**: `{ "group": string, "proxy": string }` (empty `proxy` clears the pick).
- **Result (`ProxySelectResult`)**: `{ "changed": boolean, "seq": number }`
- **Errors**: `not_found` (`group` or `proxy`), `conflict` (`state: "not_selectable"`).

#### `proxy.watch` (`stream` / `inline`, policy: `latest`)
- **Params (`ProxyWatchParams`)**: `{ credit?, maxBatchMs?, maxBatchBytes? }`
- **Snapshot**: `ProxyGroups`
- **Event (`ProxyDelta`)**:
  ```ts
  {
    order?: string[] | null;
    groups?: GroupInfo[]; // Whole updated GroupInfo entries
    nodes?: NodeInfo[];   // Whole updated NodeInfo entries
    removed?: string[];   // Removed group/node names
  }
  ```

#### `delay.test` (`unary` / `concurrent`)
Tests a single proxy node or group.
- **Params (`DelayTestParams`)**:
  ```json
  {
    "proxy": "Node-A",
    "url": "https://www.gstatic.com/generate_204",
    "timeout": 5000,
    "expected": "204"
  }
  ```
  *(`url`, `timeout` (ms), and `expected` (e.g. `"200/204/300-399"`) are optional.)*
- **Result (`DelayResult`)**:
  ```ts
  {
    name: string;
    url: string;
    value: number; // > 0: latency in ms; -1: timeout; -2: failure
  }
  ```

#### `delay.run` (`stream` / `inline`, policy: `resync`)
Batch latency testing with streaming per-node results (recommended for group tests in UI).
- **Params (`DelayRunParams`)**: `{ proxies: string[], url?: string, timeout?: number, concurrency?: number, expected?: string, credit?, maxBatchMs?, maxBatchBytes? }`
- **Snapshot**: `Empty` (omitted from `result`, only `{ "sub": number }`)
- **Event (`DelayRunEvent`)**:
  - `{ "type": "result", "name": string, "url": string, "value": number }` (`> 0` ms, `-1` timeout, `-2` failure)
  - `{ "type": "done" }` (stream ends naturally after `done`)

---

### 4.5 Traffic, Connections, and Rules

#### `traffic.watch` (`stream` / `inline`, policy: `latest`)
- **Params (`TrafficWatchParams`)**:
  ```json
  { "intervalMs": 1000, "onlyProxy": false, "changesOnly": false, "credit": 4 }
  ```
- **Snapshot & Event (`Traffic`)**:
  ```ts
  {
    up: number;        // Upload rate (bytes/sec)
    down: number;      // Download rate (bytes/sec)
    totalUp: number;   // Cumulative upload bytes since last traffic.reset
    totalDown: number; // Cumulative download bytes since last traffic.reset
  }
  ```

#### `connection.watch` (`stream` / `inline`, policy: `resync`)
- **Params (`ConnectionWatchParams`)**: `{ counters?: boolean /* default true */, credit?, maxBatchMs?, maxBatchBytes? }`
- **Snapshot (`ConnectionSnapshot`)**: `{ connections: ConnectionInfo[] }`
- **Event (`ConnectionDelta`)**:
  Apply in strict order: **`opened` -> `counters` & `ended` -> `closed`** (a short-lived connection can appear in both `opened` and `closed` in the same batch; an `opened` entry with an existing `id` replaces it).
  ```ts
  {
    opened?: ConnectionInfo[];
    closed?: number[]; // uint64 connection IDs
    counters?: Array<{ id: number; upload: number; download: number }>;
    ended?: Array<{
      id: number;
      reason: "local" | "remote" | "finished" | "timeout" | "reset" | "core" | "error" | "failed";
      endedAt: number; // Unix ms
      message?: string;
    }>;
  }
  ```
- **Key `ConnectionInfo` fields**:
  `id` (`uint64`), `start` (Unix ms), `network` (`"tcp" | "udp"`), `sourceIp`, `sourcePort`, `destinationIp?`, `destinationPort`, `host?`, `sniffHost?`, `inboundType` (e.g. `"tun"`), `dnsMode?` (`"normal" | "fake-ip" | "redir-host" | "hosts"`), `uid?`, `process?` (Android package name from `resolve_package`), `chains: string[]` (exit first), `rule`, `rulePayload?`, `ruleIndex?`, `upload`, `download`, `mitm?`, `failure?: { kind: "timeout"|"refused"|"unreachable"|"dns"|"handshake"|"other", message: string }`, `timing?: { accepted, dnsStart?, dnsEnd?, routed?, dialStart?, connected?, tls?, dialEnd?, targetTls?, decrypted? }`.

#### `connection.close` (`unary` / `concurrent`)
- **Params (`ConnectionCloseParams`)**: `{ "ids": [123, 124] }` OR `{ "all": true }` (one of `ids` or `all: true` is required, otherwise `invalid_params`).
- **Result**: `{}` (`Empty`)

#### `rule.list` (`unary` / `concurrent`)
- **Params**: `{}`
- **Result (`RuleList`)**:
  ```ts
  {
    rules: Array<{
      type: string;    // e.g. "DOMAIN-SUFFIX", "PROCESS-NAME", "GEOIP", "MATCH"
      payload: string;
      target: string;  // Group or built-in outbound name
    }>
  }
  ```

---

### 4.6 Network State Sync

#### `network.update` (`unary` / `serial`)
Call from Android `ConnectivityManager.NetworkCallback` whenever the default network or its DNS servers change.
- **Params (`NetworkUpdateParams`)**:
  ```json
  {
    "dnsServers": ["8.8.8.8:53", "1.1.1.1:53"], // optional SocketAddr strings ("ip:port")
    "interfaceChanged": true // default false; true resets network and closes stale connections over old interface
  }
  ```
- **Result**: `{}` (`Empty`)

#### `network.reset` (`unary` / `concurrent`)
Resets DNS resolver connections without tearing down active user flows.
- **Params**: `{}`
- **Result**: `{}`

---

### 4.7 MITM, Modules, Capture, and Scripts (`cap: "mitm"`)

All `mitm.*` methods require `features.mitm === true` (enabled on `libconcord.so` Android builds).
> **Wire Casing Note**: Pay special attention to **kebab-case** field names inside `MitmCertificateInfo`, `MitmExchangeSummary`, `MitmExchange`, `MitmApp`, `MitmRouteNote`, and `MitmQueryAnswer` (`not-before`, `not-after`, `request-size`, `response-size`, `content-type`, `status-class`, `action-kinds`, `connection-id`, `original-url`, `request-header`, `response-header`, `process-path`, `rule-payload`, `median-duration`).

#### `mitm.certificate` (`unary` / `concurrent`)
Reads the existing local MITM root CA certificate (public cert only; never returns private keys).
- **Params**: `{}`
- **Result (`MitmCertificate`)**:
  ```ts
  {
    certificate?: {
      pem: string;          // -----BEGIN CERTIFICATE----- ...
      fingerprint: string;  // SHA-256 hex fingerprint (pass to options.mitmTrustedCa once device trusts it)
      subject: string;
      "not-before": string; // RFC 3339
      "not-after": string;  // RFC 3339
    } | null;
  }
  ```

#### `mitm.generateCertificate` (`unary` / `concurrent`)
Generates (or rotates) a new local MITM root CA stored under `<home>/mitm/` and returns its public certificate info.
- **Params**: `{}`
- **Result (`MitmCertificate`)**: `{ certificate: MitmCertificateInfo }`

#### `mitm.moduleStatus` (`unary` / `concurrent`)
Returns the runtime status of all modules declared in the active profile's `mitm.modules` list, in order.
- **Params**: `{}`
- **Result (`MitmModuleStatusList`)**:
  ```ts
  {
    modules: Array<{
      name: string;
      enabled: boolean;
      inForce: boolean;
      problem?: { reason: "unreadable"; detail: string } | { reason: "duplicate" } | null;
      off?: { reason: "requirement" | "requirementUnreadable" } | null;
      resources: Array<{
        url: string;
        kind: "script" | "map-local" | "jq";
        lines: number[];
        file?: string | null;
        state: "ok" | "fetching" | "failed" | "missing";
        error?: { reason: "dns" | "tls" | "timeout" | "connection" | "http" | "other"; status?: number | null; detail: string } | null;
      }>;
      refusedRules: Array<{ line: number; detail: string }>;
      hostNetwork: MitmModuleNetwork;
    }>;
  }
  // MitmListEdit = { replace: boolean; before: string[]; after: string[] }
  // MitmModuleNetwork = { nameserver?, defaultNameserver?, fakeIpFilter?, nameserverPolicy?, hosts?, routeAddress?, routeExcludeAddress?, bypassDomain?, lines? }
  ```

#### `mitm.fetchModule` (`unary` / `concurrent`)
Triggers background re-download of remote script / map-local / jq files referenced by installed modules.
- **Params (`MitmFetchModuleParams`)**: `{ "name"?: string | null }` (omit or `null` to refresh all modules).
- **Result**: `{}` (`Empty`). Completion is emitted on `events.watch` as `resourceUpdate` with `kind: "mitmModule"`.

#### `mitm.readModule` (`unary` / `concurrent`)
Parses and previews a Surge `.sgmodule`, Loon plugin, Quantumult X snippet, or Stash override without applying it.
- **Params (`MitmModuleReadParams`)**:
  ```json
  {
    "text": "#!name=Sample Module\n[URL Rewrite]\n...",
    "arguments": { "key": "val" },
    "attachments": {},
    "language": "zh-Hans"
  }
  ```
  *(Only `text` is required.)*
- **Result (`MitmModuleView`)**:
  ```ts
  {
    format: "surge" | "loon" | "quantumult-x" | "stash";
    meta: {
      name?: string | null; desc?: string | null; author?: string | null;
      icon?: string | null; homepage?: string | null; category?: string | null;
      system?: string | null; requirement?: string | null; argumentsDesc?: string | null;
    };
    off?: { reason: "requirement" | "requirementUnreadable" } | null;
    arguments: Array<{
      name: string;
      kind: { type: "text" } | { type: "switch" } | { type: "select"; options: string[] };
      number: boolean; default: string; label?: string | null; desc?: string | null; line: number;
    }>;
    resources: Array<{ url: string; kind: "script" | "map-local" | "jq"; lines: number[] }>;
    declaredScripts: number[];
    asksConsent: boolean;
    issues: Record<string, Array<{ index: number; kind: string; message: string }>>;
    views: Record<string, Array<{ index: number; view: { type: string; [k: string]: unknown } }>>;
    rules: Array<{ line: number; rule: string; policy: { builtin: string } | { named: string }; noResolve: boolean; extendedMatching: boolean; requiresResolve?: boolean }>;
    ruleSets: Array<{ name: string; domain: boolean; source: Record<string, unknown>; provider?: { behavior: string; format: string } | null }>;
    network: MitmModuleNetwork;
    ignored: Array<{ line: number; text: string; reason: string; detail?: string | null }>;
  }
  ```

#### `mitm.validate` (`unary` / `concurrent`)
Validates a raw `mitm` section object (same kebab-case keys as YAML `mitm:`).
- **Params (`MitmValidateParams`)**: `{ "config": { "enable": true, "hostname": [...], "url-rewrite": [...], ... } }`
- **Result (`MitmValidateResult`)**:
  ```ts
  {
    issues: Record<string, Array<{
      index: number; // 0-based line index in that list
      kind: "syntax" | "missing" | "unknown" | "unsupported" | "invalid" | "pattern" | "jq" | "resource" | "script";
      message: string;
    }>>;
    views?: Record<string, Array<{ index: number; view: Record<string, unknown> }>>;
  }
  ```

#### `mitm.exchanges` (`unary` / `concurrent`)
Lists captured HTTP/HTTPS exchanges for a specific connection ID (requires `options.mitmCapture = true` during capture).
- **Params (`MitmExchangesParams`)**: `{ "connection": 123 }` (`uint64` connection ID from `connection.watch`).
- **Result (`MitmExchangesResult`)**:
  ```ts
  {
    result: {
      capturing: boolean;
      since?: string | null; // RFC 3339
      exchanges: MitmExchangeSummary[];
      closed: boolean;
    }
  }
  ```

#### `mitm.query` (`unary` / `concurrent`)
Paginated, filterable query across all captured MITM exchanges (newest first).
- **Params (`MitmQueryParams`)**:
  ```ts
  {
    filter?: {
      statuses?: Array<"1xx" | "2xx" | "3xx" | "4xx" | "5xx" | "failed" | "pending">;
      methods?: string[];    // case-insensitive (e.g. ["GET", "POST"])
      kinds?: Array<"json" | "html" | "script" | "css" | "image" | "font" | "media" | "text" | "other">;
      hosts?: string[];      // exact hostname without port, case-insensitive
      apps?: string[];       // connection process/package name; "" for unknown
      rewritten?: boolean | null;
      slowMs?: number | null;// >= 0
      text?: string | null;  // substring match in URL, method, content-type, error, app
      from?: number | null;  // Unix ms (>= 0)
      to?: number | null;    // Unix ms (>= from)
    };
    before?: number | null;  // pass previous `next` for older page
    limit?: number | null;   // 1..=64 (default 64; 0 or > 64 rejected as invalid_params)
    since?: number | null;   // pass previous `version` for incremental polling
    facets?: boolean;        // default false
    rateFrom?: number | null;// Unix ms (>= 0) for per-second request/error buckets
  }
  ```
- **Result (`MitmQueryAnswer`)**:
  ```ts
  {
    capturing: boolean;
    since?: string | null; // RFC 3339
    version: number;       // pass as `since` on next poll
    oldest: number;        // lowest exchange ID still in ring buffer
    held: number;
    matched: number;
    exchanges: MitmExchangeSummary[];
    next?: number | null;  // pass as `before` for next page
    unmatched?: number[];  // IDs that changed since `since` and no longer match
    facets?: {
      status: Record<string, number>;
      method: Record<string, number>;
      kind: Record<string, number>;
      app: Record<string, number>;
    } | null;
    rate?: Array<{ t: number; requests: number; errors: number }> | null;
    "median-duration"?: number | null; // ms
  }
  ```
- **`MitmExchangeSummary` shape**:
  ```ts
  {
    id: number; start: string; /* RFC 3339 */ pending?: boolean; duration: number; /* ms */
    method: string; url: string; status: number; /* 0 while pending */
    "request-size": number; "response-size": number; error?: string;
    host: string; path: string; "content-type"?: string;
    "status-class": "1xx"|"2xx"|"3xx"|"4xx"|"5xx"|"failed"|"pending";
    kind: "json"|"html"|"script"|"css"|"image"|"font"|"media"|"text"|"other";
    rewritten?: boolean; "action-kinds"?: string[];
    answer?: "map-local"|"reject"|"redirect"|"script"|null;
    "connection-id"?: number | null;
    app?: { process: string; "process-path"?: string; uid?: number | null } | null;
  }
  ```

#### `mitm.exchange` (`unary` / `concurrent`)
Returns full details (headers, actions, route, TTFB) for one captured exchange ID.
- **Params (`MitmExchangeParams`)**: `{ "id": 42 }`
- **Result (`MitmExchangeResult`)**: `{ result?: MitmExchange | null }` (extends `MitmExchangeSummary` with `connection?`, `"original-url"?`, `proto`, `reason?`, `ttfb`, `"request-header": Record<string, string[]>`, `"response-header"?: Record<string, string[]> | null`, `actions: Array<{ kind, phase?, detail?, module? }>`, `route?: { rule?, "rule-payload"?, chains: string[] } | null`).

#### `mitm.body` (`unary` / `concurrent`)
Fetches the captured request or response body for one exchange ID (Base64-encoded).
- **Params (`MitmBodyParams`)**: `{ "id": 42, "response": true }` (`response` defaults to `false` for request body).
- **Result (`MitmBodyResult`)**: `{ result?: { data: string /* base64 */, truncated?: boolean, encoding?: string } | null }`

#### `mitm.runScript` (`unary` / `concurrent`)
Executes a named QuickJS script declared in the active `mitm.script` or an enabled module.
- **Params (`MitmScriptParams`)**: `{ "name": "script-name" }`
- **Result (`MitmScriptResult`)**:
  ```ts
  {
    result: {
      logs: string[];
      result?: string; // JSON-encoded $done(...) output
      error?: string;
    }
  }
  ```

---

### 4.8 Probes, DNS, and Observability Streams

#### `probe.outboundIp` (`unary` / `concurrent`)
Queries external IP/Geo endpoints through a specified proxy or group, with optional 30-minute route-reuse optimization.
- **Params (`OutboundIpParams`)**:
  ```json
  {
    "proxy": "Proxy",
    "urls": ["https://api.ip.sb/geoip", "https://ipinfo.io/json"],
    "timeout": 8000,
    "reuse": null
  }
  ```
  *(Pass a previous result's `route` string as `reuse` to skip network I/O when the route has not changed; response will return `reused: true` with empty `body`.)*
- **Result (`OutboundIp`)**:
  ```ts
  {
    url: string;
    body: string;
    delay: number;      // ms
    chains: string[];
    error?: string | null;
    epoch: number;
    version: number;
    route?: string | null; // opaque reuse token
    reused?: boolean;
  }
  ```

#### `probe.services` (`unary` / `concurrent`)
Checks streaming / AI service reachability and region through a specific proxy or group.
- **Params (`ServicesParams`)**:
  ```json
  {
    "proxy": "Proxy",
    "names": ["google", "github", "chatgpt", "claude", "gemini", "youtube", "netflix"],
    "timeout": 8000
  }
  ```
  - Passing `"names": []` runs all **13 built-in checkers**: `"google"`, `"github"`, `"youtube"`, `"chatgpt"`, `"claude"`, `"gemini"`, `"netflix"`, `"disney-plus"`, `"prime-video"`, `"spotify"`, `"tiktok"`, `"discord"`, `"bilibili"`.
  - Unknown names are silently ignored. Calling again for the same service cancels any older in-flight check for that service.
- **Result (`ServiceList`)**:
  ```ts
  {
    items: Array<{
      name: string;
      status:
        | "available" | "unavailable" | "restricted" | "disallowed-isp"
        | "blocked" | "unsupported-region" | "originals-only" | "coming-soon"
        | "timeout" | "failed";
      region?: string;   // ISO country/region code when detected
      ip?: string;       // Observed exit IP when reported by endpoint
      delay?: number;    // Latency in ms
      chains?: string[];
      checkedAt: number; // Unix ms
      epoch: number;
      version: number;
    }>
  }
  ```

#### `dns.query` (`unary` / `concurrent`)
Runs an interactive DNS query through the core's active DNS resolver (requires an applied config).
- **Params (`DnsQueryParams`)**: `{ "name": "example.com", "qtype": "A" }` (`qtype` optional, default `"A"`; accepts standard record types such as `"A"`, `"AAAA"`, `"CNAME"`, `"TXT"`, `"HTTPS"`, `"MX"`).
- **Result (`DnsQueryResult`)**:
  ```ts
  {
    rcode: number;
    questions: Array<{ name: string; qtype: number; qclass: number }>;
    truncated: boolean;
    recursionDesired: boolean;
    recursionAvailable: boolean;
    authenticData: boolean;
    checkingDisabled: boolean;
    answers: Array<{ name: string; rtype: number; ttl: number; data: string }>;
    authorities: Array<{ name: string; rtype: number; ttl: number; data: string }>;
    additionals: Array<{ name: string; rtype: number; ttl: number; data: string }>;
  }
  ```

#### `dns.clearCache` (`unary` / `serial`) / `dns.flushFakeIp` (`unary` / `serial`)
- `dns.clearCache`: `{}` -> `{}` — clears Concord's main DNS response cache.
- `dns.flushFakeIp`: `{}` -> `{}` — flushes the Fake-IP mapping table.

#### `dns.watch` (`stream` / `inline`, policy: `drop_oldest`)
Streams live DNS resolutions handled by Concord.
- **Params (`DnsWatchParams`)**: `{ credit?, maxBatchMs?, maxBatchBytes? }`
- **Snapshot**: `Empty` (omitted from `result`, only `{ "sub": number }`)
- **Event (`DnsEntry`)**:
  ```ts
  {
    id?: number;       // uint64 monotonic ID referenced by ConnectionInfo.dnsQueries
    domain: string;
    type: string;      // e.g. "A", "AAAA", "HTTPS"
    initiator: "app" | "rule" | "direct" | "proxy" | "other";
    upstream?: string;
    cached?: boolean;
    answers: string[];
    rcode?: string;
    error?: string;
    delay: number;     // ms
    time: number;      // Unix ms
  }
  ```

#### `log.watch` (`stream` / `inline`, policy: `drop_oldest`)
- **Params**: `{ level?: "debug"|"info"|"warning"|"error"|"silent", ignoreLogLevel?: boolean /* default false */, credit?, maxBatchMs?, maxBatchBytes? }`
- **Snapshot**: `Empty` (only `{ "sub": number }`)
- **Event (`LogEntry`)**: `{ level: LogLevel, time: number /* Unix ms */, text: string }`

#### `events.watch` (`stream` / `inline`, policy: `resync`)
- **Params**: `{ delays?: boolean /* default false */, state?: boolean /* default false */, credit?, maxBatchMs?, maxBatchBytes? }`
- **Snapshot**: `Empty` (only `{ "sub": number }`)
- **Event (`CoreEvent`)** discriminated by `type`:
  - `{ type: "resourceUpdate", kind: "proxyProvider"|"ruleProvider"|"geo"|"mitmModule", name, phase: "updating"|"updated"|"failed"|"unchanged", error? }`
  - `{ type: "dialerLoop", name }`
  - `{ type: "delay", name, url, value }`
  - `{ type: "scriptNotification", script, title, subtitle?, body?, url?, at?, connection?, exchange? }`
  - `{ type: "stateChanged", seq, origin: "host"|"controller"|"core", change: { type: "selected", group, proxy } | { type: "general" } | { type: "applied" } }`

---

### 4.9 Tailscale / Mesh (`mesh.*`)

Verified directly against `third_party/concord/schema/api.json`, `crates/api/src/control/mesh.rs`, `crates/config/src/mesh.rs`, `crates/mesh/src/{claims.rs,service_start.rs,remembered.rs}`, `crates/tsnet/{build.rs,build_plan.rs,src/lib.rs,go/{go.mod,login.go,main.go,protect_android.go}}`, `crates/dns/src/mesh.rs`, `crates/tunnel/src/route.rs`, `crates/engine/src/apply/env.rs`, and `crates/embed/src/lib.rs` (commit `fcd534e1`).

#### Runtime Packaging Prerequisite (`libconcord_tsnet.so`)

- Concord's Tailscale engine is **not** statically linked into `libconcord.so`. Instead, `concord-tsnet` (`crates/tsnet/src/lib.rs`) dynamically `dlopen()`s **`libconcord_tsnet.so`** (a Go `c-shared` library built from `third_party/concord/crates/tsnet/go/` using `sagernet/tailscale`) **on demand only when an applied profile sets `mesh.tailscale.enable: true`**.
- **Zero-cost when disabled**: If `mesh.tailscale.enable` is omitted or `false`, `libconcord_tsnet.so` is never loaded (0 B Go heap overhead in `:vpn`). Once loaded, the Go runtime remains resident for the lifetime of the `:vpn` process and reports memory via `core.stats` → `tailscale.goBytes`.
- **Android Build & Bundling Requirement**:
  - `crates/tsnet/go/go.mod` pins exact **`toolchain go1.27.3`** (`build.rs` and `crates/tsnet/go/build.sh` refuse mismatched `GOVERSION`).
  - Cross-compiling for Android `arm64-v8a` requires `GOOS=android GOARCH=arm64 CGO_ENABLED=1` with the NDK Clang compiler and `-Wl,-z,max-page-size=16384` (for Android 15+ 16 KB ELF alignment), outputting `android/app/src/main/jniLibs/arm64-v8a/libconcord_tsnet.so`.
  - SHA-256 pinning is intentionally disabled on Android (`crates/tsnet/build_plan.rs`: `pins(required, "android") == false`) because the library lives inside the signed APK's read-only `nativeLibraryDir`, where Android's linker resolves `dlopen("libconcord_tsnet.so")` automatically (and `CONCORD_TSNET_LIB` may also override the path if needed).
  - If `libconcord_tsnet.so` is absent when `mesh.tailscale.enable: true` is applied, `mesh.status` transitions to `state: "failed"` with `LoadError::NotFound`.
- **Android Socket Protection**: `crates/tsnet/go/protect_android.go` wires `netns.SetAndroidProtectFunc` and bionic `getifaddrs` (`netmon.RegisterInterfaceGetter`, Android API 30+ netlink-safe) so every Tailscale UDP/TCP/DERP/WireGuard/netcheck socket passes through Concord's `protect(fd)` callback into `VpnService.protect(fd)`.

#### RPC Methods (`MeshNetwork = "tailscale"`)

##### `mesh.status` (`unary` / `concurrent`)
Returns the current snapshot of the joined tailnet. Reading `mesh.status` also triggers a peer `rx`/`tx` counter refresh (counter updates do **not** emit `mesh.watch` events).
- **Params (`MeshParams`)**: `{ "network": "tailscale" }`
- **Result (`MeshStatus`)**:
  ```ts
  {
    network: "tailscale";
    state: "running" | "stopped" | "starting" | "needsLogin" | "needsApproval" | "failed";
    login:
      | { state: "idle" }
      | { state: "fetching" }
      | { state: "ready"; url: string }      // OAuth URL to open in system browser
      | { state: "failed"; error: string };  // Retry only when host calls mesh.login
    error?: string;      // Present when state === "failed"
    name: string;        // Tailnet name (empty before netmap arrives)
    own?: MeshPeer | null;
    exitNode: string;    // Active exit node peer `id`, or "" for none
    peers: MeshPeer[];
  }

  interface MeshPeer {
    id: string;
    name: string;
    dnsName: string;
    addrs: string[];     // e.g. ["100.64.0.2", "fd7a:115c:a1e0::2"]
    os: string;
    online: boolean;
    exitOption: boolean; // True when this peer advertises itself as an exit node
    lastSeen: number;    // Unix ms (0 when unknown)
    keyExpiry: number;   // Unix ms (0 when key does not expire)
    routes: string[];    // Peer subnet routes when accept-routes=true (excludes default & own IPs)
    rx: number;          // uint64 bytes
    tx: number;          // uint64 bytes
  }
  ```

##### `mesh.watch` (`stream` / `inline`, policy: `latest`)
Subscribes to `MeshStatus` state/login/peer transitions (duplicate unchanged ticks are suppressed; remember to replenish `$/credit`).
- **Params (`MeshWatchParams`)**: `{ "network": "tailscale", "credit"?: 4, "maxBatchMs"?: 16, "maxBatchBytes"?: 51200 }`
- **Snapshot & `$/event` data**: `MeshStatus`

##### `mesh.login` (`unary` / `serial`)
Requests a fresh interactive OAuth login link for a running tailnet node that is currently in `needsLogin` (for example after `login.state === "failed"` or an expired link).
- **Params (`MeshParams`)**: `{ "network": "tailscale" }`
  - **Important**: `mesh.login` accepts **only `network`**. Parameters such as `hostname`, `auth-key`, `control-url`, `accept-routes`, and `exit-node` are supplied through the `mesh.tailscale` config section (see below), not `mesh.login`.
  - **Initial OAuth Behavior (`crates/tsnet/go/login.go`)**: When a node starts without an `auth-key` and enters `needsLogin`, `loginTracker.onState` automatically initiates the first OAuth request (`fetching` → `ready` with `login.url`, 30s timeout). Call `mesh.login` to request a new link if the previous one failed or expired.
- **Result**: `{}` (`Empty`). The resulting OAuth URL arrives asynchronously in `MeshStatus.login = { state: "ready", url }` on `mesh.watch` / `mesh.status`.
- **Errors**: `unavailable("mesh.tailscale")` if node is stopped or already logged in (`tailscale node does not need a login`); `unsupported("mesh.tailscale")` if interactive login is unsupported.

##### `mesh.logout` (`unary` / `serial`)
Logs the node out of its tailnet and clears credentials on the control server.
- **Params (`MeshParams`)**: `{ "network": "tailscale" }`
- **Result**: `{}` (`Empty`)

##### `mesh.setExitNode` (`unary` / `serial`) — Host-Owned Android Caveat
- **Params (`MeshExitNodeParams`)**: `{ "network": "tailscale", "exitNode": "<peer-ip-or-name | 'auto:any' | ''>" }`
- **Result**: `{}` (`Empty`)
- **CRITICAL (`crates/api/src/control/mesh.rs:53-59`, `crates/embed/src/lib.rs:82`)**: Embedded `libconcord.so` always runs with `profile_controller: false` (`self.host_owned() == true`). Therefore, calling `mesh.setExitNode` directly on Android **always fails with `unsupported_capability("exit_node_live")`** (`"the host sets the exit node with the config it applies"`).
- **Required Android Pattern**: Persist the chosen `exitNode` in `VpnSettings` and re-apply via `config.apply` (`source.compose`) updating `/mesh/tailscale/exit-node`. Concord's `Mesh::reconcile` detects the exit-node change and updates the running node without requiring re-login.

##### `mesh.ping` (`unary` / `concurrent`)
Pings a tailnet peer by IP address and reports latency and transport path.
- **Params (`MeshPingParams`)**: `{ "network": "tailscale", "addr": "100.64.0.3", "timeoutMs": 3000 }`
  - `addr` must parse as an IP literal (`invalid_params` otherwise).
  - `timeoutMs` must be `> 0`; capped internally at `CONTROL_TIMEOUT` (`30_000` ms).
- **Result (`MeshPingResult`)**:
  ```ts
  {
    latencyUs: number;                     // uint64 microseconds
    path: "direct" | "relay" | "peer";     // WireGuard direct, DERP relay, or peer relay
    via: string;                           // peer endpoint, DERP region code, or "ip:port:vni:<id>"
  }
  ```

#### Enabling Tailscale Without Editing User YAML (`config.apply` `source.compose`)

1. **`config.patch` cannot enable or modify `mesh.tailscale`**: `ConfigPatchParams` (`crates/api/src/control/config.rs`) contains no `mesh` keys.
2. **Host Injection via `config.apply` (`source.compose`)**: Even when a user's base YAML profile contains no `mesh:` section, `:vpn` can inject `mesh.tailscale` cleanly by applying the active profile through `source.compose` with a single RFC 6901 `replace` patch (combined with any user Compose patches):
   ```json
   {
     "source": {
       "compose": {
         "compose": {
           "source": { "path": "/data/user/0/dev.prisme.concord/files/profiles/<id>.yaml", "inbounds": false, "system": false },
           "host-effects": true,
           "patch": [
             {
               "op": "replace",
               "path": "/mesh/tailscale",
               "value": {
                 "enable": true,
                 "hostname": "prisme-android",
                 "auth-key": "",
                 "control-url": "",
                 "state-dir": "tailscale",
                 "ephemeral": false,
                 "accept-routes": true,
                 "exit-node": "",
                 "exit-node-allow-lan-access": true,
                 "dialer-proxy": ""
               }
             }
           ]
         },
         "options": { "memoryWatchdog": true, "memoryLimit": 94371840, "memorySafetyMargin": 12582912, "memoryReportOnly": true },
         "tailscaleInbound": { "tcp": [], "udp": [] }
       }
     }
   }
   ```
   - All `mesh.tailscale` YAML keys (`crates/config/src/mesh.rs`):
     - `enable` (`bool`): Must be `true` to join the tailnet (omitted/`false` disables it completely).
     - `hostname` (`string`): Device label in the tailnet (defaults to OS hostname when empty).
     - `auth-key` (`string`): Optional reusable/ephemeral pre-auth key; once logged in, tsnet retires the key and uses persisted machine state. Leave `""` for interactive OAuth login.
     - `control-url` (`string`): Optional custom Headscale/control server URL (`http://` or `https://` with valid host[:port], no `user@` userinfo; leave `""` for official Tailscale).
     - `state-dir` (`string`): **Must be a relative subdirectory inside `core.init.home`** (`HomeDir::confine_profile_subdir` rejects absolute paths outside `home` and rejects reserved prefixes `mitm`, `database.sqlite*`, `shared_preferences.json`). Empty defaults to `"tailscale"` (`<filesDir>/concord/tailscale`), storing `tailscaled.state` and `concord-suffixes.json`. When `ephemeral: true`, state stays in RAM (`mem.Store`). Ensure `android:allowBackup="false"` (or backup exclusion) protects `<filesDir>/concord/tailscale`.
     - `ephemeral` (`bool`): Registers an ephemeral node with in-memory state (`false` recommended on Android so login persists across VPN restarts).
     - `accept-routes` (`bool`): Accepts advertised peer subnet routes (Concord automatically drops subnets overlapping the device's own local Wi-Fi/cellular interfaces via `Claims::new`).
     - `exit-node` (`string`): Peer IP/name, `"auto:any"`, or `""`.
     - `exit-node-allow-lan-access` (`bool`): Keeps local LAN reachable when an exit node is active.
     - `dialer-proxy` (`string`): Optional proxy/group carrying Tailscale TCP control/DERP traffic (`""` = direct protected socket; `"TAILSCALE"` is rejected as self-loop). UDP WireGuard sockets stay direct via `protect(fd)`.
     - `tailscaleInbound` (top-level `ApplySetup` on host-owned Android): Optional `{ tcp: number[], udp: number[] }` forwarding tailnet ports to loopback (port `1` is forbidden/reserved for PeerAPI; keep `[]` on mobile).
   - Once `mesh.tailscale.enable: true` is active, **`TAILSCALE`** is automatically registered as a built-in outbound target for rules and proxy groups (excluded from `include-all`).

#### Android TUN, `bypassLan`, MagicDNS & Fake-IP Interaction

- **CRITICAL — `bypassLan` vs Tailscale CIDRs (`100.64.0.0/10` & `fd7a:115c:a1e0::/48`)**:
  - Standard Android LAN-bypass lists exclude `100.64.0.0/10` (RFC 6598 CGNAT, used by Tailscale IPv4 & `100.100.100.100`) and `fc00::/7` (ULA IPv6, containing Tailscale's `fd7a:115c:a1e0::/48`).
  - **Required Android `VpnService.Builder` Rule**: Whenever Tailscale is enabled, `PrismeVpnService` MUST keep `100.64.0.0/10` (both API 33+ `excludeRoute` omission and API 26–32 complement route inclusion) and `fd7a:115c:a1e0::/48` (when IPv6 is enabled) **routed inside the TUN** even when `bypassLan == true`; otherwise all Tailscale peers and `100.100.100.100` bypass Concord and become unreachable.
  - Note for advertised RFC1918 subnet routes (`accept-routes: true`, e.g. `10.x.x.x/16` or `192.168.x.x/24`): if `bypassLan == true`, RFC1918 destinations bypass TUN unless non-overlapping accepted subnet routes are added to `VpnService.Builder` or `bypassLan` is disabled.
- **MagicDNS & Fake-IP Coexistence (`crates/dns/src/mesh.rs`, `crates/tunnel/src/route.rs`)**:
  - Concord intercepts all tailnet DNS names (MagicDNS suffix, single-label peer completions, split-DNS forwarded domains, and `64.100.in-addr.arpa`) inside `Resolver::mesh_answer` / `mesh_lookup` **before `nameserver-policy`, upstream DNS, and Fake-IP (`198.18.0.0/15`)**.
  - Tailscale hostnames therefore **never receive Fake-IPs**; apps receive real `100.x.y.z` / `fd7a:...` peer addresses straight from Concord's hijacked TUN DNS (`172.19.0.2`), requiring no extra `addDnsServer("100.100.100.100")`.
  - Remembered MagicDNS suffixes (`concord-suffixes.json`) fail-closed to `TAILSCALE` during startup/reconnection instead of leaking private hostnames to upstream DNS.
  - Tailscale peer IPs, MagicDNS names, and accepted subnet routes are claimed **before** `TunnelMode` (`rule` / `global` / `direct`) and user `rules:`, so tailnet access works in all tunnel modes.

#### OAuth Browser Login & Credential Security Policy

- **External Browser Allowlist (`openExternalUrl`)**:
  - Permit `https://login.tailscale.com/` (exact host, HTTPS only, no userinfo) for standard Tailscale interactive OAuth login.
  - When a custom Headscale `controlUrl` is configured, permit launching `MeshStatus.login.url` **only** when it uses `https://` AND its exact `scheme + host + effectivePort` matches the user's explicitly configured `controlUrl` origin, after showing a confirmation dialog naming the destination host. Reject `http://`, `javascript:`, `file:`, `intent:`, and unrelated origins from untrusted YAML profiles.
- **Secret Hygiene**: Never log `auth-key` (`tskey-auth-...`), never include it in Settings JSON exports, store it only in `:vpn`'s `0600` private storage, and keep `<filesDir>/concord/tailscale` excluded from Android backups.

---

## 5. Recommended Android Lifecycle Sequence

1. **Process Boot (`:vpn` process only — never load `libconcord.so` in the UI process!)**:
   - `concord_start(on_thread_start, jvm)` -> assert `== 0`.
   - `session = concord_open_callback(deliver, ctx, release)` -> assert `!= 0`.
   - `core.hello` (`protocol: {min:1, max:1}`) -> verify `platform.capabilities` includes `"tun.inherited"`.
   - `core.init` (`{ home: "<filesDir>/concord", sdkInt: Build.VERSION.SDK_INT }`).
2. **VPN Start (`PrismeVpnService.kt`)**:
   - Seed initial underlying system DNS via `network.update` before `config.apply`.
   - `config.apply` (`{ source: { whole: { path: "<activeProfilePath>", options: { ... } } } }`).
   - `concord_set_platform_host(&host)` -> assert `== 0`.
   - `pfd = VpnService.Builder()...establish()` -> `rawFd = pfd.detachFd()` (do **not** close `pfd`!).
   - `handle = concord_adopt_fd(rawFd)` -> assert `!= 0` (even on `0`, do **not** close `rawFd`).
   - `tun.start` (`{ source: { kind: "inherited", handle }, mtu: 1500, address: ["172.19.0.1/30"], dns: ["172.19.0.2"] }`).
   - Subscribe `ConnectivityManager.NetworkCallback` -> emit `network.update` (with `SocketAddr` `"ip:53"` / `"[ipv6]:53"`).
3. **VPN Stop / `onRevoke()`**:
   - Unregister `NetworkCallback`.
   - `tun.stop` (`{}`).
   - `concord_set_platform_host(NULL)` (releases previous host global ref via `release`).
   - `stopForeground(STOP_FOREGROUND_REMOVE)`.

---

## 6. `:vpn` Process Memory Optimization Notes (Upstream-Unmodified `libconcord.so`)

Verified directly against `bins/android/src/core.rs`, `crates/engine/src/host.rs`, `crates/engine/src/oom.rs`, and `crates/engine/src/oom/arbiter.rs` (commit `fcd534e1`):

1. **Fixed Upstream Defaults (cannot be changed without modifying `third_party/concord`)**:
   - `bins/android/src/core.rs:21` passes `EmbedOptions { host: HostProfile::android(), capabilities: CAPABILITIES, workers: None }`. `workers: None` queries `concord_platform::assignable_cpus()` (typically 8 Tokio workers on flagship Android SoCs), and `HostProfile::android()` uses `ResourceProfile::default()` (unlike `HostProfile::ios()` which hard-caps flows/buffers/44 MiB).
2. **Effective Runtime Knobs Usable Today (zero submodule changes)**:
   - **Process Isolation (`android:process=":vpn"`)**: Guard `Application.onCreate()` by process name so `libconcord.so` is ONLY loaded in `:vpn`. Closing the UI drops the ~240+ MB WebView process completely while `:vpn` stays resident at ~50–70 MB PSS.
   - **Exact `core.setPressure` vs `core.releaseMemory` Semantics (`arbiter.rs:18-24, 160-175`)**:
     - `core.setPressure({ level: 1 })` **does NOT trim buffer pools or allocator pages** (pool pressure remains `None`; only MITM pressure rises to `1`).
     - **`core.releaseMemory({})`** immediately and **losslessly** drops shared PacketBuf / StreamBuffer / TUN pools and runs `concord_platform::release_free_memory()` **without** closing active connections — ideal when the UI disconnects or backgrounds!
     - **`core.setPressure({ level: 2 })`** (Warning) or **`3`** (Critical) immediately runs both pool/allocator release AND holds pool pressure for 60 seconds (auto-expires) — wire to `onTrimMemory(MODERATE/LOW/BACKGROUND -> 2, CRITICAL/COMPLETE -> 3)`.
   - **Enable Lossless Memory Watchdog via `config.apply` / `config.patch` `options` (`oom.rs:46-77`)**:
     - Watchdog is **disabled by default** on Android. Passing:
       ```json
       "options": {
         "memoryWatchdog": true,
         "memoryLimit": 94371840,
         "memorySafetyMargin": 12582912,
         "memoryReportOnly": true
       }
       ```
       enables automatic periodic pool/allocator trimming whenever `:vpn` RSS approaches budget or connection count shrinks (`idle_release`), while `memoryReportOnly: true` guarantees Concord **never forcibly kills active VPN connections**.
   - **Keep `mitmCapture: false` when not actively inspecting MITM traffic**, and call **`concord_close(uiSession)`** when the UI IPC client disconnects so all UI streams (`connection.watch`, `traffic.watch`, `log.watch`, `dns.watch`) stop buffering immediately.
