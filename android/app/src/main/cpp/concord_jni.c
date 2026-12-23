#include "concord_abi.h"

#include <android/log.h>
#include <jni.h>
#include <limits.h>
#include <pthread.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

#define LOG_TAG "PrismeConcordJNI"
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

/*
 * Compile-time C ABI drift guards matching upstream Rust #[repr(C)] ConcordPlatformHost
 * (third_party/concord/bins/android/src/abi.rs).
 */
_Static_assert(
    sizeof(ConcordPlatformHost) == 5 * sizeof(void *),
    "ConcordPlatformHost size drifted from 5-pointer #[repr(C)] layout");
_Static_assert(
    offsetof(ConcordPlatformHost, context) == 0 * sizeof(void *),
    "ConcordPlatformHost.context offset mismatch");
_Static_assert(
    offsetof(ConcordPlatformHost, protect) == 1 * sizeof(void *),
    "ConcordPlatformHost.protect offset mismatch");
_Static_assert(
    offsetof(ConcordPlatformHost, resolve_uid) == 2 * sizeof(void *),
    "ConcordPlatformHost.resolve_uid offset mismatch");
_Static_assert(
    offsetof(ConcordPlatformHost, resolve_package) == 3 * sizeof(void *),
    "ConcordPlatformHost.resolve_package offset mismatch");
_Static_assert(
    offsetof(ConcordPlatformHost, release) == 4 * sizeof(void *),
    "ConcordPlatformHost.release offset mismatch");

static JavaVM *g_jvm = NULL;
static pthread_key_t g_detach_key;
static bool g_detach_key_ready = false;

typedef struct JniPlatformHostCtx {
    jobject host_ref;
    jmethodID mid_protect;
    jmethodID mid_resolve_uid;
    jmethodID mid_resolve_package;
} JniPlatformHostCtx;

typedef struct JniSessionCtx {
    jobject callback_ref;
    jmethodID mid_on_message;
} JniSessionCtx;

static void detach_thread_dtor(void *value) {
    if (!value || !g_jvm) {
        return;
    }
    JNIEnv *env = NULL;
    if ((*g_jvm)->GetEnv(g_jvm, (void **)&env, JNI_VERSION_1_6) == JNI_OK) {
        (*g_jvm)->DetachCurrentThread(g_jvm);
    }
}

/*
 * Obtains a JNIEnv for the current thread.
 * Existing JVM threads (JNI_OK) are never touched or detached.
 * Native threads attached from JNI_EDETACHED register a pthread TLS key so
 * DetachCurrentThread() is always invoked before the pthread exits (including
 * dynamic Tokio spawn_blocking threads after idle keep-alive expiry), preventing
 * ART's "Native thread exiting without having called DetachCurrentThread" abort.
 */
static JNIEnv *get_jni_env(void) {
    if (!g_jvm) {
        return NULL;
    }
    JNIEnv *env = NULL;
    jint status = (*g_jvm)->GetEnv(g_jvm, (void **)&env, JNI_VERSION_1_6);
    if (status == JNI_OK) {
        return env;
    }
    if (status == JNI_EDETACHED) {
        JavaVMAttachArgs args = {
            .version = JNI_VERSION_1_6,
            .name = "concord-worker",
            .group = NULL,
        };
        if ((*g_jvm)->AttachCurrentThreadAsDaemon(g_jvm, &env, &args) == JNI_OK) {
            if (g_detach_key_ready) {
                int rc = pthread_setspecific(g_detach_key, (void *)1);
                if (rc != 0) {
                    LOGE("pthread_setspecific failed with rc=%d", rc);
                }
            }
            return env;
        }
        LOGE("AttachCurrentThreadAsDaemon failed");
        return NULL;
    }
    LOGE("GetEnv failed with status=%d", (int)status);
    return NULL;
}

static bool clear_exception_if_any(JNIEnv *env, const char *where) {
    if ((*env)->ExceptionCheck(env)) {
        LOGE("Unhandled Java exception in %s", where);
        (*env)->ExceptionDescribe(env);
        (*env)->ExceptionClear(env);
        return true;
    }
    return false;
}

static void on_concord_thread_start(void *context) {
    (void)context;
    (void)get_jni_env();
}

static bool jni_protect(void *context, int32_t fd) {
    JniPlatformHostCtx *ctx = (JniPlatformHostCtx *)context;
    if (!ctx || !ctx->host_ref) {
        return false;
    }
    JNIEnv *env = get_jni_env();
    if (!env) {
        return false;
    }
    jboolean ok = (*env)->CallBooleanMethod(env, ctx->host_ref, ctx->mid_protect, (jint)fd);
    if (clear_exception_if_any(env, "protect")) {
        return false;
    }
    return ok == JNI_TRUE;
}

static int32_t jni_resolve_uid(
    void *context,
    int32_t protocol,
    const char *source,
    const char *target) {
    JniPlatformHostCtx *ctx = (JniPlatformHostCtx *)context;
    if (!ctx || !ctx->host_ref || !source || !target) {
        return -1;
    }
    JNIEnv *env = get_jni_env();
    if (!env) {
        return -1;
    }
    jstring jsrc = (*env)->NewStringUTF(env, source);
    if (clear_exception_if_any(env, "resolveUid.src") || !jsrc) {
        if (jsrc) {
            (*env)->DeleteLocalRef(env, jsrc);
        }
        return -1;
    }
    jstring jdst = (*env)->NewStringUTF(env, target);
    if (clear_exception_if_any(env, "resolveUid.dst") || !jdst) {
        (*env)->DeleteLocalRef(env, jsrc);
        if (jdst) {
            (*env)->DeleteLocalRef(env, jdst);
        }
        return -1;
    }
    jint uid = (*env)->CallIntMethod(
        env, ctx->host_ref, ctx->mid_resolve_uid, (jint)protocol, jsrc, jdst);
    (*env)->DeleteLocalRef(env, jsrc);
    (*env)->DeleteLocalRef(env, jdst);
    if (clear_exception_if_any(env, "resolveUid")) {
        return -1;
    }
    return (int32_t)uid;
}

static size_t jni_resolve_package(
    void *context,
    int32_t uid,
    uint8_t *buffer,
    size_t capacity) {
    JniPlatformHostCtx *ctx = (JniPlatformHostCtx *)context;
    if (!ctx || !ctx->host_ref) {
        return 0;
    }
    JNIEnv *env = get_jni_env();
    if (!env) {
        return 0;
    }
    jbyteArray arr = (jbyteArray)(*env)->CallObjectMethod(
        env, ctx->host_ref, ctx->mid_resolve_package, (jint)uid);
    if (clear_exception_if_any(env, "resolvePackage")) {
        if (arr) {
            (*env)->DeleteLocalRef(env, arr);
        }
        return 0;
    }
    if (!arr) {
        return 0;
    }
    jsize len = (*env)->GetArrayLength(env, arr);
    if (len <= 0) {
        (*env)->DeleteLocalRef(env, arr);
        return 0;
    }
    size_t ulen = (size_t)len;
    if (ulen <= capacity && buffer != NULL) {
        (*env)->GetByteArrayRegion(env, arr, 0, len, (jbyte *)buffer);
        if (clear_exception_if_any(env, "resolvePackage.GetByteArrayRegion")) {
            (*env)->DeleteLocalRef(env, arr);
            return 0;
        }
    }
    (*env)->DeleteLocalRef(env, arr);
    return ulen;
}

static void jni_release_platform_host(void *context) {
    JniPlatformHostCtx *ctx = (JniPlatformHostCtx *)context;
    if (!ctx) {
        return;
    }
    JNIEnv *env = get_jni_env();
    if (env && ctx->host_ref) {
        (*env)->DeleteGlobalRef(env, ctx->host_ref);
    }
    free(ctx);
}

static bool jni_deliver(void *context, const uint8_t *data, size_t len) {
    JniSessionCtx *ctx = (JniSessionCtx *)context;
    if (!ctx || !ctx->callback_ref) {
        return false;
    }
    if (len > (size_t)INT32_MAX) {
        LOGE("Incoming RPC payload exceeds jsize limit: %zu", len);
        return false;
    }
    JNIEnv *env = get_jni_env();
    if (!env) {
        return false;
    }
    jbyteArray arr = (*env)->NewByteArray(env, (jsize)len);
    if (clear_exception_if_any(env, "deliver.NewByteArray") || !arr) {
        if (arr) {
            (*env)->DeleteLocalRef(env, arr);
        }
        return false;
    }
    if (len > 0 && data != NULL) {
        (*env)->SetByteArrayRegion(env, arr, 0, (jsize)len, (const jbyte *)data);
        if (clear_exception_if_any(env, "deliver.SetByteArrayRegion")) {
            (*env)->DeleteLocalRef(env, arr);
            return false;
        }
    }
    jboolean keep = (*env)->CallBooleanMethod(env, ctx->callback_ref, ctx->mid_on_message, arr);
    (*env)->DeleteLocalRef(env, arr);
    if (clear_exception_if_any(env, "deliver.onMessage")) {
        return false;
    }
    return keep == JNI_TRUE;
}

static void jni_release_session(void *context) {
    JniSessionCtx *ctx = (JniSessionCtx *)context;
    if (!ctx) {
        return;
    }
    JNIEnv *env = get_jni_env();
    if (env && ctx->callback_ref) {
        (*env)->DeleteGlobalRef(env, ctx->callback_ref);
    }
    free(ctx);
}

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM *vm, void *reserved) {
    (void)reserved;
    g_jvm = vm;
    if (!g_detach_key_ready) {
        int rc = pthread_key_create(&g_detach_key, detach_thread_dtor);
        if (rc != 0) {
            LOGE("pthread_key_create failed with rc=%d", rc);
            return JNI_ERR;
        }
        g_detach_key_ready = true;
    }
    return JNI_VERSION_1_6;
}

JNIEXPORT jint JNICALL Java_dev_prisme_concord_ConcordNative_nativeStart(
    JNIEnv *env,
    jobject thiz) {
    (void)env;
    (void)thiz;
    return (jint)concord_start(on_concord_thread_start, NULL);
}

JNIEXPORT jint JNICALL Java_dev_prisme_concord_ConcordNative_nativeSetPlatformHost(
    JNIEnv *env,
    jobject thiz,
    jobject host) {
    (void)thiz;
    if (!host) {
        return (jint)concord_set_platform_host(NULL);
    }

    jclass cls = (*env)->GetObjectClass(env, host);
    if (!cls) {
        return -1;
    }

    jmethodID mid_protect = (*env)->GetMethodID(env, cls, "protect", "(I)Z");
    if (clear_exception_if_any(env, "nativeSetPlatformHost.protect") || !mid_protect) {
        (*env)->DeleteLocalRef(env, cls);
        return -1;
    }

    jmethodID mid_resolve_uid = (*env)->GetMethodID(
        env, cls, "resolveUid", "(ILjava/lang/String;Ljava/lang/String;)I");
    if (clear_exception_if_any(env, "nativeSetPlatformHost.resolveUid") || !mid_resolve_uid) {
        (*env)->DeleteLocalRef(env, cls);
        return -1;
    }

    jmethodID mid_resolve_package = (*env)->GetMethodID(env, cls, "resolvePackage", "(I)[B");
    (*env)->DeleteLocalRef(env, cls);
    if (clear_exception_if_any(env, "nativeSetPlatformHost.resolvePackage") || !mid_resolve_package) {
        return -1;
    }

    JniPlatformHostCtx *ctx = (JniPlatformHostCtx *)calloc(1, sizeof(JniPlatformHostCtx));
    if (!ctx) {
        return -1;
    }

    jobject global_ref = (*env)->NewGlobalRef(env, host);
    if (clear_exception_if_any(env, "nativeSetPlatformHost.NewGlobalRef") || !global_ref) {
        if (global_ref) {
            (*env)->DeleteGlobalRef(env, global_ref);
        }
        free(ctx);
        return -1;
    }

    ctx->host_ref = global_ref;
    ctx->mid_protect = mid_protect;
    ctx->mid_resolve_uid = mid_resolve_uid;
    ctx->mid_resolve_package = mid_resolve_package;

    ConcordPlatformHost c_host = {
        .context = ctx,
        .protect = jni_protect,
        .resolve_uid = jni_resolve_uid,
        .resolve_package = jni_resolve_package,
        .release = jni_release_platform_host,
    };

    /*
     * Ownership of `ctx` transfers unconditionally to libconcord.so here.
     * Even when concord_set_platform_host returns -1, Rust drops CHost and invokes
     * jni_release_platform_host(ctx) immediately. Do NOT free ctx here.
     */
    return (jint)concord_set_platform_host(&c_host);
}

JNIEXPORT jlong JNICALL Java_dev_prisme_concord_ConcordNative_nativeAdoptFd(
    JNIEnv *env,
    jobject thiz,
    jint fd) {
    (void)env;
    (void)thiz;
    /*
     * For fd >= 0, libconcord.so unconditionally takes ownership and closes fd
     * (including when returning 0). Caller must never close fd afterwards.
     */
    return (jlong)concord_adopt_fd((int32_t)fd);
}

JNIEXPORT jlong JNICALL Java_dev_prisme_concord_ConcordNative_nativeOpenCallback(
    JNIEnv *env,
    jobject thiz,
    jobject callback) {
    (void)thiz;
    if (!callback) {
        return 0L;
    }

    jclass cls = (*env)->GetObjectClass(env, callback);
    if (!cls) {
        return 0L;
    }

    jmethodID mid_on_message = (*env)->GetMethodID(env, cls, "onMessage", "([B)Z");
    (*env)->DeleteLocalRef(env, cls);

    if (clear_exception_if_any(env, "nativeOpenCallback.GetMethodID") || !mid_on_message) {
        return 0L;
    }

    JniSessionCtx *ctx = (JniSessionCtx *)calloc(1, sizeof(JniSessionCtx));
    if (!ctx) {
        return 0L;
    }

    jobject global_ref = (*env)->NewGlobalRef(env, callback);
    if (clear_exception_if_any(env, "nativeOpenCallback.NewGlobalRef") || !global_ref) {
        if (global_ref) {
            (*env)->DeleteGlobalRef(env, global_ref);
        }
        free(ctx);
        return 0L;
    }

    ctx->callback_ref = global_ref;
    ctx->mid_on_message = mid_on_message;

    /*
     * Ownership of `ctx` transfers unconditionally to libconcord.so here.
     * Even when concord_open_callback returns 0, Rust drops Callback and invokes
     * jni_release_session(ctx) immediately. Do NOT free ctx here.
     */
    return (jlong)concord_open_callback(jni_deliver, ctx, jni_release_session);
}

JNIEXPORT jboolean JNICALL Java_dev_prisme_concord_ConcordNative_nativeSend(
    JNIEnv *env,
    jobject thiz,
    jlong session,
    jbyteArray data) {
    (void)thiz;
    if (session == 0L || !data) {
        return JNI_FALSE;
    }

    jsize len = (*env)->GetArrayLength(env, data);
    if (len < 0) {
        return JNI_FALSE;
    }
    if (len == 0) {
        int32_t ok = concord_send((uint64_t)session, NULL, 0u);
        return ok != 0 ? JNI_TRUE : JNI_FALSE;
    }

    jbyte *bytes = (*env)->GetByteArrayElements(env, data, NULL);
    if (!bytes) {
        clear_exception_if_any(env, "nativeSend.GetByteArrayElements");
        return JNI_FALSE;
    }

    int32_t ok = concord_send((uint64_t)session, (const uint8_t *)bytes, (size_t)len);
    (*env)->ReleaseByteArrayElements(env, data, bytes, JNI_ABORT);
    return ok != 0 ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL Java_dev_prisme_concord_ConcordNative_nativeClose(
    JNIEnv *env,
    jobject thiz,
    jlong session) {
    (void)env;
    (void)thiz;
    if (session != 0L) {
        concord_close((uint64_t)session);
    }
}
