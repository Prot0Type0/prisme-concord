plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "dev.prisme.concord"
    compileSdk = 35
    ndkVersion = "28.2.13676358"

    defaultConfig {
        applicationId = "dev.prisme.concord"
        minSdk = 26
        targetSdk = 35
        versionCode = 10
        versionName = "0.2.9"

        val githubRepoProp = providers.gradleProperty("prismeGithubRepo")
            .orElse("Prot0Type0/prisme-concord")
            .get()
            .trim()
            .replace("\\", "")
            .replace("\"", "")
        val concordCommitProp = runCatching {
            val headFile = rootProject.file("../.git/modules/third_party/concord/HEAD")
            if (headFile.isFile) {
                val raw = headFile.readText(Charsets.UTF_8).trim()
                if (raw.startsWith("ref:")) {
                    val refFile = rootProject.file("../.git/modules/third_party/concord/${raw.removePrefix("ref:").trim()}")
                    if (refFile.isFile) refFile.readText(Charsets.UTF_8).trim().take(12) else ""
                } else {
                    raw.take(12)
                }
            } else {
                ""
            }
        }.getOrDefault("")
            .filter { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }

        buildConfigField("String", "GITHUB_REPO", "\"$githubRepoProp\"")
        buildConfigField("String", "CONCORD_COMMIT", "\"$concordCommitProp\"")

        ndk {
            abiFilters += listOf("arm64-v8a")
        }

        externalNativeBuild {
            cmake {
                cFlags += listOf("-Wall", "-Wextra", "-Werror", "-std=c11")
                arguments += listOf("-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
        freeCompilerArgs += listOf("-Werror")
    }

    buildFeatures {
        buildConfig = true
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.31.6"
        }
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
