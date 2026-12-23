cmake_minimum_required(VERSION 3.22.1)
project(prisme_jni LANGUAGES C)

set(CONCORD_JNI_LIB_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}")
set(CONCORD_SO "${CONCORD_JNI_LIB_DIR}/libconcord.so")

if(NOT EXISTS "${CONCORD_SO}")
    message(FATAL_ERROR
        "libconcord.so not found at ${CONCORD_SO}. "
        "Build it first using scripts/build-concord-android.ps1 or scripts/build-concord-android.sh."
    )
endif()

add_library(prisme_jni SHARED
    concord_jni.c
)

set_target_properties(prisme_jni PROPERTIES
    C_STANDARD 11
    C_STANDARD_REQUIRED ON
    C_EXTENSIONS OFF
)

target_include_directories(prisme_jni PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}"
)

# Link via -L/-l so DT_NEEDED is always bare "libconcord.so" even if libconcord.so omits DT_SONAME.
target_link_directories(prisme_jni PRIVATE
    "${CONCORD_JNI_LIB_DIR}"
)

find_library(ANDROID_LOG_LIB log REQUIRED)

target_link_libraries(prisme_jni PRIVATE
    concord
    ${ANDROID_LOG_LIB}
)

if(ANDROID_ABI STREQUAL "arm64-v8a" OR ANDROID_ABI STREQUAL "x86_64")
    target_link_options(prisme_jni PRIVATE "-Wl,-z,max-page-size=16384")
endif()
