#!/usr/bin/env python3
"""
Upstream Concord JSON-RPC 2.0 & C ABI contract drift checker.

Verifies that every JSON-RPC method and key wire-format field relied upon by
`web/src/lib/{concord-rpc.ts,types.ts}` and
`android/.../{ConcordCore.kt,PrismeVpnService.kt,VpnIpcServer.kt}`
still matches `third_party/concord/schema/api.json`, and that `concord_abi.h`
declares all 6 required C ABI symbols.

Uses only the Python 3 standard library. Exits non-zero on any drift.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
API_SCHEMA_PATH = REPO_ROOT / "third_party" / "concord" / "schema" / "api.json"
WEB_RPC_PATH = REPO_ROOT / "web" / "src" / "lib" / "concord-rpc.ts"
WEB_TYPES_PATH = REPO_ROOT / "web" / "src" / "lib" / "types.ts"
ANDROID_CORE_PATH = (
    REPO_ROOT / "android" / "app" / "src" / "main" / "java" / "dev" / "prisme" / "concord" / "ConcordCore.kt"
)
ANDROID_VPN_PATH = (
    REPO_ROOT / "android" / "app" / "src" / "main" / "java" / "dev" / "prisme" / "concord" / "PrismeVpnService.kt"
)
ANDROID_IPC_SERVER_PATH = (
    REPO_ROOT / "android" / "app" / "src" / "main" / "java" / "dev" / "prisme" / "concord" / "VpnIpcServer.kt"
)
ABI_HEADER_PATH = REPO_ROOT / "android" / "app" / "src" / "main" / "cpp" / "concord_abi.h"

REQUIRED_C_ABI_SYMBOLS = (
    "concord_start",
    "concord_set_platform_host",
    "concord_adopt_fd",
    "concord_open_callback",
    "concord_send",
    "concord_close",
)

# Critical upstream $defs properties relied on by Android & Web clients.
REQUIRED_SCHEMA_FIELDS: dict[str, tuple[str, ...]] = {
    "HelloParams": ("client", "protocol"),
    "HelloResult": ("protocol", "server", "methods", "limits"),
    "CoreInitParams": ("home", "sdkInt"),
    "CoreStatsParams": ("view",),
    "CoreStats": ("rss", "process", "connections", "dns", "rules", "tun", "runtime", "tailscale"),
    "SetPressureParams": ("level",),
    "WarningList": ("warnings",),
    "Warning": ("level", "code", "path", "message", "key", "subject"),
    "ConfigApplyParams": ("source",),
    "ConfigApplyResult": ("warnings", "compose", "digest"),
    "ComposeReport": ("inbounds", "removed", "hostEffects", "unresolved"),
    "ConfigComposeParams": ("compose", "options", "host", "tailscaleInbound"),
    "Options": (
        "delayTestTimeout",
        "testUrl",
        "memoryWatchdog",
        "memoryLimit",
        "memorySafetyMargin",
        "memoryReportOnly",
    ),
    "ConfigPatchParams": (
        "mode",
        "allowLan",
        "bindAddress",
        "mixedPort",
        "findProcessMode",
        "ipv6",
        "logLevel",
        "unifiedDelay",
        "tcpConcurrent",
        "options",
    ),
    "ChangeSeq": ("seq",),
    "GeneralState": (
        "seq",
        "port",
        "socksPort",
        "mixedPort",
        "allowLan",
        "bindAddress",
        "mode",
        "logLevel",
        "ipv6",
        "tcpConcurrent",
        "unifiedDelay",
        "findProcessMode",
        "sniffing",
        "tun",
        "selections",
        "fellBack",
    ),
    "GeoUpdateParams": ("type",),
    "TrafficWatchParams": ("intervalMs", "onlyProxy", "changesOnly", "credit"),
    "Traffic": ("up", "down", "totalUp", "totalDown"),
    "TunStartParams": ("source", "mtu", "address", "dns"),
    "NetworkUpdateParams": ("dnsServers", "interfaceChanged"),
    "ProxyWatchParams": ("credit",),
    "ProxyGroups": ("order", "groups", "nodes"),
    "ProxyDelta": ("order", "groups", "nodes", "removed"),
    "GroupInfo": (
        "name",
        "type",
        "now",
        "all",
        "testUrl",
        "expectedStatus",
        "fixed",
        "hidden",
        "icon",
        "emptyFallback",
    ),
    "NodeInfo": ("name", "type", "provider"),
    "ProxyStatesParams": ("names",),
    "ProxyStates": ("proxies",),
    "ProxyState": ("name", "udp", "alive", "history", "extra"),
    "UrlHealth": ("url", "alive", "history"),
    "DelayRecord": ("time", "delay"),
    "ProxySelectParams": ("group", "proxy"),
    "ProxySelectResult": ("changed", "seq"),
    "DelayTestParams": ("proxy", "url", "timeout", "expected"),
    "DelayResult": ("name", "url", "value"),
    "DelayRunParams": ("proxies", "url", "timeout", "concurrency", "expected", "credit"),
    "ConnectionWatchParams": ("counters", "credit"),
    "ConnectionSnapshot": ("connections",),
    "ConnectionDelta": ("opened", "closed", "counters"),
    "ConnectionInfo": (
        "id",
        "start",
        "network",
        "sourceIp",
        "sourcePort",
        "destinationIp",
        "destinationPort",
        "host",
        "sniffHost",
        "inboundType",
        "dnsMode",
        "uid",
        "process",
        "chains",
        "rule",
        "rulePayload",
        "upload",
        "download",
        "mitm",
    ),
    "ConnectionCloseParams": ("ids", "all",),
    "RuleList": ("rules",),
    "RuleEntry": ("type", "payload", "target"),
    "LogWatchParams": ("level", "ignoreLogLevel", "credit"),
    "LogEntry": ("level", "time", "text"),
    "DnsWatchParams": ("credit",),
    "DnsEntry": (
        "id",
        "domain",
        "type",
        "initiator",
        "upstream",
        "cached",
        "answers",
        "rcode",
        "error",
        "delay",
        "time",
    ),
    "DnsQueryParams": ("name", "qtype"),
    "DnsQueryResult": ("rcode", "answers", "authorities", "additionals"),
    "DnsRecord": ("name", "rtype", "ttl", "data"),
    "MitmCertificate": ("certificate",),
    "MitmCertificateInfo": ("pem", "fingerprint", "subject", "not-before", "not-after"),
    "MitmModuleStatusList": ("modules",),
    "MitmModuleStatus": (
        "name",
        "enabled",
        "inForce",
        "problem",
        "off",
        "resources",
        "refusedRules",
        "hostNetwork",
    ),
    "MitmFetchModuleParams": ("name",),
    "MitmModuleReadParams": ("text",),
    "MitmModuleView": (
        "format",
        "meta",
        "off",
        "resources",
        "declaredScripts",
        "asksConsent",
        "issues",
        "views",
        "rules",
        "ignored",
    ),
    "MitmQueryParams": ("filter", "limit"),
    "MitmFilter": ("text",),
    "MitmExchangeSummary": (
        "id",
        "method",
        "url",
        "status",
        "request-size",
        "response-size",
        "content-type",
        "status-class",
        "action-kinds",
    ),
    "MitmExchange": ("id", "request-size", "response-size"),
    "MitmQueryAnswer": ("capturing", "exchanges", "matched", "median-duration"),
    "MitmBodyParams": ("id", "response"),
    "MitmScriptParams": ("name",),
    "MitmScriptResult": ("result",),
    "MitmScriptOutput": ("logs", "result", "error"),
    "OutboundIpParams": ("proxy", "urls", "timeout", "reuse"),
    "OutboundIp": ("url", "body", "delay", "chains", "error", "epoch", "version", "route", "reused"),
    "ServicesParams": ("proxy", "names", "timeout"),
    "ServiceList": ("items",),
    "ServiceItem": ("name", "status", "region", "ip", "delay", "chains", "checkedAt", "epoch", "version"),
    "MeshParams": ("network",),
    "MeshWatchParams": ("network", "credit"),
    "MeshExitNodeParams": ("network", "exitNode"),
    "MeshStatus": ("network", "state", "login", "error", "name", "own", "exitNode", "peers"),
    "MeshPeer": (
        "id",
        "name",
        "dnsName",
        "addrs",
        "os",
        "online",
        "exitOption",
        "lastSeen",
        "keyExpiry",
        "routes",
        "rx",
        "tx",
    ),
    "MeshPingParams": ("network", "addr", "timeoutMs"),
    "MeshPingResult": ("latencyUs", "path", "via"),
    "TailscaleStats": ("goBytes",),
    "TailscaleInbound": ("tcp", "udp"),
}

# Critical wire-format fields that must remain present in web/src/lib/types.ts.
REQUIRED_WEB_TYPE_TOKENS = (
    "'MMDB'",
    "'ASN'",
    "'GEOSITE'",
    "'not-before'",
    "'not-after'",
    "'request-size'",
    "'response-size'",
    "'content-type'",
    "'status-class'",
    "'action-kinds'",
)


def _skip_balanced_generics(source: str, pos: int) -> int:
    """If `source[pos:]` starts with `<...>`, return index past the matching `>`."""
    n = len(source)
    while pos < n and source[pos].isspace():
        pos += 1
    if pos >= n or source[pos] != "<":
        return pos
    depth = 0
    in_str: str | None = None
    i = pos
    while i < n:
        ch = source[i]
        if in_str is not None:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == in_str:
                in_str = None
            i += 1
            continue
        if ch in ("'", '"', "`"):
            in_str = ch
        elif ch == "=" and i + 1 < n and source[i + 1] == ">":
            i += 2
            continue
        elif ch == "<":
            depth += 1
        elif ch == ">":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return pos


def extract_ts_rpc_calls(source: str) -> list[tuple[str, str]]:
    """Return list of `(method_name, expected_kind_group)` from concord-rpc.ts."""
    found: list[tuple[str, str]] = []
    # Match rpcRaw<Nested<Type>>('foo.bar', ...) with balanced generic scanning
    call_arg_re = re.compile(r"\s*\(\s*['\"]([a-z]+\.[a-zA-Z]+)['\"]")
    for m in re.finditer(r"\.rpcRaw\b", source):
        after_generics = _skip_balanced_generics(source, m.end())
        arg_match = call_arg_re.match(source, after_generics)
        if arg_match:
            found.append((arg_match.group(1), "unary_or_rpc"))
    # Match openStream / subscribeStream / subscribeNativeStream<TSnapshot, TEvent>('foo.bar', ...)
    for m in re.finditer(
        r"\b(?:openStream|subscribeStream|subscribeNativeStream|startStream|watchStream)\b",
        source,
    ):
        after_generics = _skip_balanced_generics(source, m.end())
        arg_match = call_arg_re.match(source, after_generics)
        if arg_match:
            found.append((arg_match.group(1), "stream"))
    # Also scan explicit quoted known stream method literals passed to stream helpers
    for m in re.finditer(
        r"['\"]((?:delay\.run|(?:traffic|proxy|connection|log|dns|events|mesh)\.watch))['\"]",
        source,
    ):
        found.append((m.group(1), "stream"))
    return found


def extract_kt_rpc_calls(source: str) -> list[tuple[str, str]]:
    """Return list of `(method_name, expected_kind_group)` from Kotlin core/VPN files."""
    found: list[tuple[str, str]] = []
    stream_spans: list[tuple[int, int]] = []
    for m in re.finditer(r'\bopenStream\(\s*(?:method\s*=\s*)?"([a-z]+\.[a-zA-Z]+)"', source):
        found.append((m.group(1), "stream"))
        stream_spans.append(m.span())
    for m in re.finditer(r'\bcall\(\s*"([a-z]+\.[a-zA-Z]+)"', source):
        found.append((m.group(1), "unary_or_rpc"))
    for m in re.finditer(r'\bmethod\s*=\s*"([a-z]+\.[a-zA-Z]+)"', source):
        if any(s <= m.start() and m.end() <= e for s, e in stream_spans):
            continue
        found.append((m.group(1), "unary_or_rpc"))
    for m in re.finditer(r'\.put\(\s*"method"\s*,\s*"([a-z]+\.[a-zA-Z]+)"', source):
        found.append((m.group(1), "unary_or_rpc"))
    for m in re.finditer(
        r'\bopt(?:Nullable)?String\(\s*"method"\s*\)\s*==\s*"([a-z]+\.[a-zA-Z]+)"',
        source,
    ):
        found.append((m.group(1), "unary_or_rpc"))
    return found


def check_schema() -> tuple[list[str], dict[str, Any]]:
    errors: list[str] = []
    if not API_SCHEMA_PATH.is_file():
        return [f"Missing upstream schema: {API_SCHEMA_PATH}"], {}

    schema = json.loads(API_SCHEMA_PATH.read_text(encoding="utf-8"))
    if schema.get("version") != 1:
        errors.append(f"Unexpected api.json schema version: {schema.get('version')!r} (expected 1)")

    methods: dict[str, dict[str, Any]] = {
        m["name"]: m for m in schema.get("methods", []) if isinstance(m, dict) and "name" in m
    }
    defs: dict[str, dict[str, Any]] = schema.get("$defs", {})
    if not methods or not defs:
        errors.append("api.json is missing methods or $defs.")
        return errors, {}

    # 1. Validate required $defs properties
    for def_name, req_props in REQUIRED_SCHEMA_FIELDS.items():
        if def_name not in defs:
            errors.append(f"Upstream $defs missing {def_name!r}")
            continue
        props = defs[def_name].get("properties", {})
        for prop in req_props:
            if prop not in props:
                errors.append(f"Upstream $defs.{def_name} missing expected property {prop!r}")

    # Verify ApplySource retains both 'whole' and 'compose' variants
    apply_variants: set[str] = set()
    for branch in defs.get("ApplySource", {}).get("oneOf", []):
        apply_variants.update(branch.get("properties", {}).keys())
    for expected_variant in ("whole", "compose"):
        if expected_variant not in apply_variants:
            errors.append(f"Upstream $defs.ApplySource missing variant {expected_variant!r}")

    # Verify TunSource retains inherited handle branch used by Android VpnService.detachFd()
    tun_source_props: set[str] = set()
    for branch in defs.get("TunSource", {}).get("oneOf", []):
        tun_source_props.update(branch.get("properties", {}).keys())
    for expected_prop in ("kind", "handle"):
        if expected_prop not in tun_source_props:
            errors.append(f"Upstream $defs.TunSource missing property {expected_prop!r}")

    # Verify DelayRunEvent retains result fields consumed by ConcordRpcClient.runDelayBatch
    delay_event_props: set[str] = set()
    for branch in defs.get("DelayRunEvent", {}).get("oneOf", []):
        delay_event_props.update(branch.get("properties", {}).keys())
    for expected_prop in ("type", "name", "url", "value"):
        if expected_prop not in delay_event_props:
            errors.append(f"Upstream $defs.DelayRunEvent missing property {expected_prop!r}")

    # 2. Validate invoked RPC methods across Web & Android sources
    checked_calls: dict[str, set[str]] = {}
    sources: list[tuple[Path, str]] = [
        (WEB_RPC_PATH, "ts"),
        (ANDROID_CORE_PATH, "kt"),
        (ANDROID_VPN_PATH, "kt"),
        (ANDROID_IPC_SERVER_PATH, "kt"),
    ]
    for path, lang in sources:
        if not path.is_file():
            errors.append(f"Missing client source file: {path}")
            continue
        text = path.read_text(encoding="utf-8")
        calls = extract_ts_rpc_calls(text) if lang == "ts" else extract_kt_rpc_calls(text)
        rel = path.relative_to(REPO_ROOT).as_posix()
        checked_calls[rel] = set()
        for method_name, kind_group in calls:
            checked_calls[rel].add(method_name)
            spec = methods.get(method_name)
            if not spec:
                errors.append(f"{rel}: calls unknown Concord RPC method {method_name!r}")
                continue
            actual_kind = spec.get("kind")
            if kind_group == "stream" and actual_kind != "stream":
                errors.append(
                    f"{rel}: {method_name!r} used as stream, but api.json declares kind={actual_kind!r}"
                )
            elif kind_group == "unary_or_rpc" and actual_kind not in ("unary", "rpc"):
                errors.append(
                    f"{rel}: {method_name!r} used as unary/rpc, but api.json declares kind={actual_kind!r}"
                )

    # 3. Validate critical wire tokens in web/src/lib/types.ts
    if not WEB_TYPES_PATH.is_file():
        errors.append(f"Missing TypeScript types file: {WEB_TYPES_PATH}")
    else:
        types_src = WEB_TYPES_PATH.read_text(encoding="utf-8")
        for token in REQUIRED_WEB_TYPE_TOKENS:
            if token not in types_src:
                errors.append(f"web/src/lib/types.ts missing expected wire token {token}")

    # 4. Validate C ABI header declares all 6 required symbols
    if not ABI_HEADER_PATH.is_file():
        errors.append(f"Missing C ABI header: {ABI_HEADER_PATH}")
    else:
        abi_src = ABI_HEADER_PATH.read_text(encoding="utf-8")
        for sym in REQUIRED_C_ABI_SYMBOLS:
            if not re.search(rf"\b{re.escape(sym)}\s*\(", abi_src):
                errors.append(f"concord_abi.h missing required C ABI declaration: {sym}")

    summary = {
        "schemaVersion": schema.get("version"),
        "upstreamMethodCount": len(methods),
        "verifiedDefs": len(REQUIRED_SCHEMA_FIELDS),
        "verifiedClientMethods": {k: sorted(v) for k, v in checked_calls.items()},
        "verifiedAbiSymbols": list(REQUIRED_C_ABI_SYMBOLS),
    }
    return errors, summary


def main() -> int:
    errors, summary = check_schema()
    if errors:
        print(json.dumps({"ok": False, "errors": errors}, indent=2, ensure_ascii=False), file=sys.stderr)
        return 1
    print(json.dumps({"ok": True, **summary}, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
