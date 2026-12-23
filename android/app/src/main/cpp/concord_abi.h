#ifndef PRISME_CONCORD_ABI_H
#define PRISME_CONCORD_ABI_H

/*
 * C ABI contract for libconcord.so (Concord Android embedded core).
 *
 * Verified directly against upstream Concord submodule (commit fcd534e1):
 *   - third_party/concord/bins/android/src/{abi.rs, core.rs, platform.rs, lib.rs}
 *   - third_party/concord/crates/ffi/src/{abi.rs, callback.rs, lib.rs}
 *
 * All callbacks may be invoked from arbitrary Concord Tokio runtime threads (both
 * long-lived workers and short-lived spawn_blocking threads). Register a JVM attachment
 * hook (AttachCurrentThreadAsDaemon paired with a pthread_key_create destructor calling
 * DetachCurrentThread on thread exit) via concord_start().
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Protocol numbers passed to ConcordPlatformHost.resolve_uid(). */
#define CONCORD_IPPROTO_TCP 6
#define CONCORD_IPPROTO_UDP 17

/* Initial UTF-8 buffer size passed to ConcordPlatformHost.resolve_package(). */
#define CONCORD_PACKAGE_INITIAL_CAPACITY 223u

/*
 * Callback invoked once on each Concord Tokio runtime worker thread before work begins.
 * Intended for JNI AttachCurrentThreadAsDaemon() on Android.
 */
typedef void (*concord_thread_start_fn)(void *context);

/*
 * Protects a raw socket fd from routing through the VPN (maps to VpnService.protect(fd)).
 * Returns false while no VPN is established; the core retries deferred sockets on next tun.start.
 */
typedef bool (*concord_protect_fn)(void *context, int32_t fd);

/*
 * Resolves the Android UID owning a connection (maps to ConnectivityManager.getConnectionOwnerUid
 * on Android API 29+; below API 29 Concord reads /proc/net directly and skips this callback).
 *
 * protocol: CONCORD_IPPROTO_TCP (6) or CONCORD_IPPROTO_UDP (17).
 * source / target: NUL-terminated "host:port" strings (IPv6 bracketed, e.g. "[2001:db8::1]:443"),
 *                  valid only for the duration of the call.
 * Returns the owning UID (>= 0), or -1 if unknown.
 */
typedef int32_t (*concord_resolve_uid_fn)(
    void *context,
    int32_t protocol,
    const char *source,
    const char *target);

/*
 * Writes the UTF-8 Android package name for `uid` into `buffer` (NOT NUL-terminated) and
 * returns the total byte length of the package name, or 0 when unknown.
 *
 * If the returned length exceeds `capacity`, Concord reallocates to that length and calls
 * this callback one more time. Do not write more than `capacity` bytes on any call.
 */
typedef size_t (*concord_resolve_package_fn)(
    void *context,
    int32_t uid,
    uint8_t *buffer,
    size_t capacity);

/*
 * Session message delivery callback for concord_open_callback().
 * Called sequentially (one message at a time) from a core runtime thread.
 *
 * data / len: UTF-8 JSON-RPC 2.0 message bytes (NOT NUL-terminated), valid ONLY during the call.
 * Returns true to keep the session open, or false when the host is gone (which terminates the
 * session and cleans up all its active stream subscriptions).
 */
typedef bool (*concord_deliver_fn)(
    void *context,
    const uint8_t *data,
    size_t len);

/*
 * Finalizer callback invoked once with `context` after Concord drops all references to a
 * platform host or callback session. Safe place to call JNI DeleteGlobalRef / free(context).
 */
typedef void (*concord_release_fn)(void *context);

/*
 * Platform callbacks supplied by Android VpnService.
 * Layout matches Rust #[repr(C)] pub struct ConcordPlatformHost.
 *
 * protect, resolve_uid, and resolve_package MUST be non-NULL.
 * release may be NULL.
 */
typedef struct ConcordPlatformHost {
    void *context;
    concord_protect_fn protect;
    concord_resolve_uid_fn resolve_uid;
    concord_resolve_package_fn resolve_package;
    concord_release_fn release;
} ConcordPlatformHost;

/*
 * Starts the process-wide singleton Concord core.
 * Only the first call initializes the runtime; later calls only report whether it is running.
 * Failed starts are not retried within the same process.
 *
 * on_thread_start: optional (may be NULL). If set, must remain valid for the life of the process.
 * context: opaque pointer forwarded to on_thread_start.
 *
 * Returns:
 *   0  if the core is running
 *  -1  if the core failed to start
 */
int32_t concord_start(concord_thread_start_fn on_thread_start, void *context);

/*
 * Replaces the active Android platform host, releasing the previous one once unused.
 * The ConcordPlatformHost struct is copied by value; pass NULL to clear the active host
 * (for example when VpnService stops or is revoked).
 *
 * Returns:
 *   0  on success
 *  -1  if the core is not running (when host != NULL and host->release != NULL,
 *      host->release(host->context) is invoked immediately before returning -1)
 */
int32_t concord_set_platform_host(const ConcordPlatformHost *host);

/*
 * Transfers ownership of a TUN file descriptor (e.g. from VpnService.Builder.establish().detachFd())
 * to Concord. The returned non-zero handle is passed to JSON-RPC `tun.start` as:
 *   {"source": {"kind": "inherited", "handle": <handle>}}
 *
 * IMPORTANT FD OWNERSHIP CONTRACT:
 *   - For any fd >= 0, Concord IMMEDIATELY wraps `fd` in an OwnedFd and owns closing it —
 *     INCLUDING when this function returns 0 because the core is not running.
 *   - The caller MUST NOT close `fd` (nor call ParcelFileDescriptor.close() after detachFd()).
 *   - For fd < 0, returns 0 immediately without touching any descriptor.
 *
 * Returns:
 *   > 0  adopted handle (single-use; consumed by tun.start or discarded by tun.stop)
 *     0  if fd < 0 or the core is not running
 */
uint64_t concord_adopt_fd(int32_t fd);

/*
 * Opens an in-process JSON-RPC 2.0 session whose outgoing messages are delivered to `deliver`.
 *
 * deliver: MUST be non-NULL.
 * context: opaque pointer forwarded to `deliver` and `release`.
 * release: optional (may be NULL). Invoked once when the session ends, or immediately before
 *          returning 0 if the core is not running.
 *
 * Returns:
 *   > 0  non-zero session ID
 *     0  if the core is not running
 */
uint64_t concord_open_callback(
    concord_deliver_fn deliver,
    void *context,
    concord_release_fn release);

/*
 * Enqueues one complete JSON-RPC 2.0 UTF-8 message onto `session`.
 *
 * If `len` exceeds the core's maxMessage limit (64 MiB), the payload is not copied; the session
 * replies with a `payload_too_large` error (id: null) and remains open.
 *
 * Returns:
 *   1  (non-zero) if the message was accepted onto the session
 *   0  if the session does not exist, the core is not running, or arguments are invalid
 *      (len > 0 with data == NULL, or len > PTRDIFF_MAX)
 */
int32_t concord_send(uint64_t session, const uint8_t *data, size_t len);

/*
 * Closes `session`, cancelling all in-flight requests and active stream subscriptions.
 * Closing an already-closed or unknown session ID is a safe no-op.
 * `release` is invoked asynchronously once the session task drops its receiver.
 */
void concord_close(uint64_t session);

#ifdef __cplusplus
}
#endif

#endif /* PRISME_CONCORD_ABI_H */
