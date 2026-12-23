param(
  [string]$NdkVersion = "28.2.13676358",
  [int]$Api = 26,
  [string]$Target = "aarch64-linux-android",
  [string]$ClangPrefix = "aarch64-linux-android",
  [string]$Abi = "arm64-v8a",
  [string]$SdkRoot = $(if ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { Join-Path $env:LOCALAPPDATA "Android\Sdk" }),
  [string]$GoExe = "",
  [switch]$SkipTsnet,
  [switch]$OnlyTsnet
)

$ErrorActionPreference = "Stop"

if ($SkipTsnet -and $OnlyTsnet) {
  throw "Cannot combine -SkipTsnet and -OnlyTsnet."
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ConcordDir = Join-Path $RepoRoot "third_party\concord"
$Ndk = Join-Path $SdkRoot "ndk\$NdkVersion"
if (-not (Test-Path $Ndk)) {
  throw "Android NDK not found at $Ndk. Install ndk;$NdkVersion via sdkmanager."
}

$HostPrebuilt = Join-Path $Ndk "toolchains\llvm\prebuilt\windows-x86_64"
$LlvmBin = Join-Path $HostPrebuilt "bin"
$ClangExe = Join-Path $LlvmBin "clang.exe"
$ClangCmd = Join-Path $LlvmBin "${ClangPrefix}${Api}-clang.cmd"
$ClangxxCmd = Join-Path $LlvmBin "${ClangPrefix}${Api}-clang++.cmd"
$ArExe = Join-Path $LlvmBin "llvm-ar.exe"
$ReadelfExe = Join-Path $LlvmBin "llvm-readelf.exe"
$NmExe = Join-Path $LlvmBin "llvm-nm.exe"
$OutDir = Join-Path $RepoRoot "android\app\src\main\jniLibs\$Abi"
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

function Assert-Elf16KbAlignment {
  param([string]$SoPath, [string]$TargetAbi)
  if ($TargetAbi -notin @("arm64-v8a", "x86_64")) { return }
  $lines = & $ReadelfExe -l $SoPath
  if ($LASTEXITCODE -ne 0) { throw "llvm-readelf failed on $SoPath" }
  $loads = @($lines | Where-Object { $_ -match '^\s*LOAD\s+' })
  if ($loads.Count -eq 0) { throw "No PT_LOAD segments found in $SoPath" }
  foreach ($line in $loads) {
    if ($line -notmatch '(0x[0-9a-fA-F]+)\s*$') {
      throw "ELF 16 KB alignment parse error for ${SoPath}: $line"
    }
    $alignVal = [Convert]::ToInt64($Matches[1], 16)
    if ($alignVal -le 0 -or ($alignVal % 16384) -ne 0) {
      throw "ELF 16 KB alignment check failed for ${SoPath} (align=$($Matches[1])): $line"
    }
  }
  Write-Host "Verified 16 KB ELF alignment ($($loads.Count) LOAD segments): $SoPath"
}

function Assert-ExportedSymbols {
  param([string]$SoPath, [string[]]$Symbols)
  $exports = & $NmExe -D --defined-only $SoPath
  if ($LASTEXITCODE -ne 0) { throw "llvm-nm failed on $SoPath" }
  $missing = @()
  foreach ($sym in $Symbols) {
    if (-not ($exports | Select-String -Pattern "\sT\s+$sym$")) {
      $missing += $sym
    }
  }
  if ($missing.Count -gt 0) {
    throw "Missing required exported symbols in ${SoPath}: $($missing -join ', ')"
  }
}

if (-not $OnlyTsnet) {
  # Pick newest CMake >= 3.22 from Android SDK (includes Ninja)
  $CmakeRoot = Join-Path $SdkRoot "cmake"
  $CmakeDir = Get-ChildItem $CmakeRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^3\.(2\d|3\d|4\d)\.' } |
    Sort-Object { [version]($_.Name -replace '[^\d\.].*$', '') } -Descending |
    Select-Object -First 1
  if (-not $CmakeDir) {
    throw "Modern Android SDK CMake (3.22+) not found under $CmakeRoot."
  }
  $CmakeBin = Join-Path $CmakeDir.FullName "bin"

  # Verify CA bundle required by release concord-android.
  # Because third_party/concord tracks an empty placeholder at assets/ca-certificates.crt,
  # restore it via git checkout in the finally block so the submodule never stays dirty.
  $CaDest = Join-Path $ConcordDir "assets\ca-certificates.crt"
  $ExpectedSha = "a41b5d356aea97a529fe27e0f7316d2f9d946d75927476cf9cf1b90637d00505"
  New-Item -ItemType Directory -Path (Split-Path $CaDest) -Force | Out-Null

  $Sysroot = (Join-Path $HostPrebuilt "sysroot") -replace '\\', '/'
  $NdkToolchainCmake = (Join-Path $Ndk "build\cmake\android.toolchain.cmake") -replace '\\', '/'

  # Prepare augmented PATH with CMake, Ninja, NDK LLVM, and Git Perl for BoringSSL + bindgen.
  # All modified process environment variables are saved and restored in the finally block below.
  $GitPerlDir = "C:\Program Files\Git\usr\bin"
  $ExtraPaths = @($CmakeBin, $LlvmBin)
  if (Test-Path $GitPerlDir) { $ExtraPaths += $GitPerlDir }
  $AugmentedPath = ($ExtraPaths -join ";") + ";" + $env:PATH

  $NinjaExe = (Join-Path $CmakeBin 'ninja.exe') -replace '\\', '/'
  $ToolchainWrapper = Join-Path $env:TEMP "concord-android-$Abi.toolchain.cmake"
  $WrapperContent = @"
set(ANDROID_ABI "$Abi")
set(ANDROID_PLATFORM "android-$Api")
set(CMAKE_MAKE_PROGRAM "$NinjaExe" CACHE FILEPATH "Ninja" FORCE)
include("$NdkToolchainCmake")
"@

  $Under = $Target -replace '-', '_'
  $Upper = $Under.ToUpperInvariant()

  # Locate libclang.dll required by bindgen (boring-sys / rquickjs-sys) on Windows.
  # Android NDK 28+ on Windows omits libclang.dll, so probe standard LLVM & Python libclang locations.
  function Resolve-LibclangDir {
    param([string]$FallbackDir)
    $candidates = @()
    if ($env:LIBCLANG_PATH) { $candidates += $env:LIBCLANG_PATH }
    $candidates += @(
      $FallbackDir,
      "C:\Program Files\LLVM\bin",
      "C:\Program Files (x86)\LLVM\bin",
      (Join-Path $env:LOCALAPPDATA "LLVM\bin")
    )
    try {
      $pyClangDir = (& python -c "import clang, pathlib; print(pathlib.Path(clang.__file__).parent / 'native')" 2>$null)
      if ($pyClangDir) { $candidates += $pyClangDir.Trim() }
    } catch {}
    foreach ($dir in $candidates) {
      if ($dir -and (Test-Path (Join-Path $dir "libclang.dll"))) {
        return $dir
      }
    }
    throw "libclang.dll not found. Install LLVM (winget install LLVM.LLVM) or 'python -m pip install libclang', or set LIBCLANG_PATH."
  }

  $LibclangDir = Resolve-LibclangDir -FallbackDir $LlvmBin
  $ClangResourceDir = Get-ChildItem (Join-Path $HostPrebuilt "lib\clang") -Directory -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending |
    Select-Object -First 1
  $BindgenArgs = "--sysroot=`"$Sysroot`" --target=${ClangPrefix}${Api}"
  if ($ClangResourceDir) {
    $ClangResourceInclude = (Join-Path $ClangResourceDir.FullName "include") -replace '\\', '/'
    $BindgenArgs = "$BindgenArgs -isystem `"$ClangResourceInclude`""
  }

  $rustEnvVars = [ordered]@{
    "PATH"                             = $AugmentedPath
    "ANDROID_NDK_HOME"                 = $Ndk
    "ANDROID_NDK_ROOT"                 = $Ndk
    "LIBCLANG_PATH"                    = $LibclangDir
    "CMAKE_GENERATOR"                  = "Ninja"
    "CMAKE_MAKE_PROGRAM"               = $NinjaExe
    "CC_$Under"                        = $ClangCmd
    "CXX_$Under"                       = $ClangxxCmd
    "AR_$Under"                        = $ArExe
    "CARGO_TARGET_${Upper}_LINKER"     = $ClangCmd
    "CMAKE_TOOLCHAIN_FILE_$Under"      = ($ToolchainWrapper -replace '\\', '/')
    "BINDGEN_EXTRA_CLANG_ARGS_$Under"  = $BindgenArgs
    "BORING_BSSL_RUST_CPPLIB"          = "c++_static"
    "CFLAGS"                           = "-DNDEBUG"
    "CXXFLAGS"                         = "-DNDEBUG"
  }

  $savedRustEnv = @{}
  $caTouched = $false
  try {
    foreach ($kv in $rustEnvVars.GetEnumerator()) {
      $savedRustEnv[$kv.Key] = [Environment]::GetEnvironmentVariable($kv.Key, "Process")
      [Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, "Process")
    }

    $needCa = $true
    if (Test-Path $CaDest) {
      if (((Get-FileHash $CaDest -Algorithm SHA256).Hash.ToLower()) -eq $ExpectedSha) {
        $needCa = $false
      }
    }
    if ($needCa) {
      Write-Host "Downloading pinned CA bundle..."
      $caTouched = $true
      Invoke-WebRequest -Uri "https://curl.se/ca/cacert-2026-09-25.pem" -OutFile $CaDest -UseBasicParsing
      $actual = (Get-FileHash $CaDest -Algorithm SHA256).Hash.ToLower()
      if ($actual -ne $ExpectedSha) {
        throw "CA bundle SHA256 mismatch: $actual"
      }
    }

    [System.IO.File]::WriteAllText($ToolchainWrapper, $WrapperContent, [System.Text.UTF8Encoding]::new($false))

    Write-Host "Building concord-android ($Target / $Abi) with NDK $NdkVersion, CMake $($CmakeDir.Name), libclang at $LibclangDir..."
    Push-Location $ConcordDir
    try {
      cargo build --release --locked --target $Target -p concord-android
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
      Pop-Location
    }

    $BuiltSo = Join-Path $ConcordDir "target\$Target\release\libconcord.so"
    if (-not (Test-Path $BuiltSo)) {
      throw "Expected output missing: $BuiltSo"
    }

    $DestSo = Join-Path $OutDir "libconcord.so"
    Copy-Item $BuiltSo $DestSo -Force
    Assert-Elf16KbAlignment -SoPath $DestSo -TargetAbi $Abi
    Assert-ExportedSymbols -SoPath $DestSo -Symbols @(
      "concord_start",
      "concord_set_platform_host",
      "concord_adopt_fd",
      "concord_open_callback",
      "concord_send",
      "concord_close"
    )
    $SizeMb = [math]::Round((Get-Item $DestSo).Length / 1MB, 2)
    Write-Host "OK: $DestSo ($SizeMb MB)"
  } finally {
    foreach ($kv in $savedRustEnv.GetEnumerator()) {
      [Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, "Process")
    }
    if (Test-Path $ToolchainWrapper) {
      Remove-Item $ToolchainWrapper -Force -ErrorAction SilentlyContinue
    }
    if ($caTouched -or (Test-Path (Join-Path $ConcordDir ".git"))) {
      & git -C $ConcordDir checkout -- assets/ca-certificates.crt 2>$null
    }
  }
}

if (-not $SkipTsnet) {
  $TsnetGoDir = Join-Path $ConcordDir "crates\tsnet\go"
  $GoModPath = Join-Path $TsnetGoDir "go.mod"
  $GoModLine = Select-String -Path $GoModPath -Pattern '^toolchain\s+(\S+)' | Select-Object -First 1
  $ExactGoMatch = $true
  if ($GoModLine) {
    $WantedGo = $GoModLine.Matches[0].Groups[1].Value
  } else {
    $GoDirLine = Select-String -Path $GoModPath -Pattern '^go\s+(\S+)' | Select-Object -First 1
    if (-not $GoDirLine) { throw "go.mod toolchain/go line not found in $TsnetGoDir" }
    $GoVer = $GoDirLine.Matches[0].Groups[1].Value
    $WantedGo = if ($GoVer.StartsWith("go")) { $GoVer } else { "go$GoVer" }
    if ($WantedGo -match '^go\d+\.\d+$') {
      $ExactGoMatch = $false
    }
  }

  function Resolve-PinnedGo {
    param([string]$Explicit, [string]$ExpectedVer, [bool]$ExactMatch = $true)
    $candidates = @()
    if ($Explicit) { $candidates += $Explicit }
    if ($env:GO) { $candidates += $env:GO }
    $candidates += (Join-Path $env:LOCALAPPDATA "Android\$ExpectedVer\bin\go.exe")
    $cmd = Get-Command go -ErrorAction SilentlyContinue
    if ($cmd) { $candidates += $cmd.Source }
    foreach ($c in $candidates) {
      if ($c -and (Test-Path $c)) {
        $prevTc = $env:GOTOOLCHAIN
        $env:GOTOOLCHAIN = "local"
        try {
          $ver = (& $c env GOVERSION 2>$null)
        } finally {
          $env:GOTOOLCHAIN = $prevTc
        }
        $trimmed = if ($ver) { $ver.Trim() } else { "" }
        if ($trimmed -eq $ExpectedVer -or (-not $ExactMatch -and $trimmed.StartsWith("$ExpectedVer."))) {
          return $c
        }
      }
    }
    throw "Required Go toolchain $ExpectedVer not found (install into `$env:LOCALAPPDATA\Android\$ExpectedVer or set GO / -GoExe, or pass -SkipTsnet)."
  }

  $GoBin = Resolve-PinnedGo -Explicit $GoExe -ExpectedVer $WantedGo -ExactMatch $ExactGoMatch
  $GoArch = switch ($Target) {
    "aarch64-linux-android" { "arm64" }
    "x86_64-linux-android" { "amd64" }
    "armv7-linux-androideabi" { "arm" }
    default { throw "Unsupported target for libconcord_tsnet.so: $Target" }
  }
  $OmitTags = ((Get-Content (Join-Path $TsnetGoDir "omit-tags.txt")) | ForEach-Object { $_.Trim() } | Where-Object { $_ }) -join " "
  $DestTsnetSo = Join-Path $OutDir "libconcord_tsnet.so"
  $DestTsnetHdr = Join-Path $OutDir "libconcord_tsnet.h"

  $ClangForCgo = "`"" + ($ClangExe -replace '\\', '/') + "`" --target=${ClangPrefix}${Api}"
  $LdFlags = "-s -w -buildid="
  $CgoLdFlags = ""
  if ($Abi -in @("arm64-v8a", "x86_64")) {
    $LdFlags = "-s -w -buildid= -extldflags=-Wl,-z,max-page-size=16384"
    $CgoLdFlags = "-Wl,-z,max-page-size=16384"
  }

  Write-Host "Building libconcord_tsnet.so ($Target / $Abi) with $WantedGo ($GoBin)..."
  Push-Location $TsnetGoDir
  $savedEnv = @{}
  $goEnvVars = @{
    "CGO_ENABLED" = "1"
    "GOOS"        = "android"
    "GOARCH"      = $GoArch
    "GOTOOLCHAIN" = "local"
    "GOENV"       = "off"
    "GOWORK"      = "off"
    "GOFLAGS"     = "-mod=readonly"
    "CC"          = $ClangForCgo
    "CGO_LDFLAGS" = $CgoLdFlags
  }
  if ($GoArch -eq "arm") { $goEnvVars["GOARM"] = "7" }
  try {
    foreach ($kv in $goEnvVars.GetEnumerator()) {
      $savedEnv[$kv.Key] = [Environment]::GetEnvironmentVariable($kv.Key, "Process")
      [Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, "Process")
    }
    & $GoBin build -buildmode=c-shared -trimpath -buildvcs=false -tags $OmitTags -ldflags $LdFlags -o $DestTsnetSo .
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } finally {
    foreach ($kv in $savedEnv.GetEnumerator()) {
      [Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, "Process")
    }
    Pop-Location
    if (Test-Path $DestTsnetHdr) { Remove-Item $DestTsnetHdr -Force -ErrorAction SilentlyContinue }
  }

  if (-not (Test-Path $DestTsnetSo)) {
    throw "Expected output missing: $DestTsnetSo"
  }
  Assert-Elf16KbAlignment -SoPath $DestTsnetSo -TargetAbi $Abi
  Assert-ExportedSymbols -SoPath $DestTsnetSo -Symbols @(
    "cts_abi_version",
    "cts_rx_ring_layout",
    "cts_start",
    "cts_rx_ring_acquire",
    "cts_rx_ring_release",
    "cts_rx_space",
    "cts_send",
    "cts_query_dns",
    "cts_control",
    "cts_serve_peerapi",
    "cts_link_changed",
    "cts_stop",
    "cts_conn_ready",
    "cts_runtime_bytes"
  )
  $TsnetMb = [math]::Round((Get-Item $DestTsnetSo).Length / 1MB, 2)
  Write-Host "OK: $DestTsnetSo ($TsnetMb MB)"
}
