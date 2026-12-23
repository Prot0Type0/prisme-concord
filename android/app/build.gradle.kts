import java.io.File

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
        versionCode = 11
        versionName = "0.2.10"

        val githubRepoProp = providers.gradleProperty("prismeGithubRepo")
            .orElse("Prot0Type0/prisme-concord")
            .get()
            .trim()
            .replace("\\", "")
            .replace("\"", "")
        val concordCommitProp = runCatching {
            val submoduleDir = rootProject.file("../third_party/concord")
            val dotGit = submoduleDir.resolve(".git")
            val gitDir = when {
                dotGit.isDirectory -> dotGit
                dotGit.isFile -> {
                    val pointer = dotGit.readText(Charsets.UTF_8).trim()
                    if (pointer.startsWith("gitdir:")) {
                        val target = pointer.removePrefix("gitdir:").trim()
                        val candidate = File(target)
                        if (candidate.isAbsolute) candidate else submoduleDir.resolve(target).canonicalFile
                    } else {
                        rootProject.file("../.git/modules/third_party/concord")
                    }
                }
                else -> rootProject.file("../.git/modules/third_party/concord")
            }
            val headFile = gitDir.resolve("HEAD")
            if (headFile.isFile) {
                val raw = headFile.readText(Charsets.UTF_8).trim()
                val resolved = if (raw.startsWith("ref:")) {
                    val refName = raw.removePrefix("ref:").trim()
                    val refFile = gitDir.resolve(refName)
                    if (refFile.isFile) {
                        refFile.readText(Charsets.UTF_8).trim()
                    } else {
                        val packedRefs = gitDir.resolve("packed-refs")
                        if (packedRefs.isFile) {
                            packedRefs.readLines(Charsets.UTF_8)
                                .firstOrNull { line ->
                                    val trimmed = line.trim()
                                    trimmed.isNotEmpty() && !trimmed.startsWith("#") && !trimmed.startsWith("^") &&
                                        trimmed.endsWith(" $refName")
                                }
                                ?.substringBefore(' ')
                                ?.trim()
                                .orEmpty()
                        } else {
                            ""
                        }
                    }
                } else {
                    raw
                }
                resolved.take(12)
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

val wwwIndexFile = layout.projectDirectory.file("src/main/assets/www/index.html").asFile
val geodbManifestFile = layout.projectDirectory.file("src/main/assets/geodb/manifest.json").asFile
val allowMissingGeodb = providers.gradleProperty("prismeAllowMissingGeodb")
    .map { it.equals("true", ignoreCase = true) }
    .orElse(false)

tasks.matching { it.name == "mergeDebugAssets" || it.name == "mergeReleaseAssets" }.configureEach {
    val requireGeodb = (name == "mergeReleaseAssets")
    val allowMissingProvider = allowMissingGeodb
    doFirst {
        if (!wwwIndexFile.isFile) {
            throw GradleException(
                "Missing ${wwwIndexFile.path}. Build the web UI first ('cd web && npm run build') " +
                    "and sync web/dist/* into android/app/src/main/assets/www/ before assembling the APK.",
            )
        }
        if (requireGeodb && !allowMissingProvider.get() && !geodbManifestFile.isFile) {
            throw GradleException(
                "Missing ${geodbManifestFile.path}. Run 'python3 scripts/fetch-geodb.py' before assembling a release APK " +
                    "(or pass -PprismeAllowMissingGeodb=true to explicitly opt out).",
            )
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
