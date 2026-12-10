param(
    [Parameter(Mandatory)] [string] $AndroidJar,
    [Parameter(Mandatory)] [string] $BuildTools,
    [Parameter(Mandatory)] [string] $SigningStore,
    [Parameter(Mandatory)] [string] $Output
)
$ErrorActionPreference = 'Stop'
if (!$env:SPIKERGPT_ANDROID_SIGNING_PASSWORD) { throw 'Set SPIKERGPT_ANDROID_SIGNING_PASSWORD for the signing store.' }
$javaBin = Join-Path $env:JAVA_HOME 'bin'
$AndroidJar = (Resolve-Path -LiteralPath $AndroidJar).Path
$BuildTools = (Resolve-Path -LiteralPath $BuildTools).Path
$SigningStore = (Resolve-Path -LiteralPath $SigningStore).Path
$Output = [IO.Path]::GetFullPath($Output)
$stage = [IO.Directory]::CreateTempSubdirectory('spikergpt-apk-').FullName

function Invoke-Step($Executable, [string[]] $Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable exited with code $LASTEXITCODE." }
}

try {
    $classes = (New-Item -ItemType Directory -Path (Join-Path $stage 'classes')).FullName
    $java = Join-Path $PSScriptRoot 'src/com/spikergpt/mobile/MainActivity.java'
    $scanner = Join-Path $PSScriptRoot 'src/com/spikergpt/mobile/PairingScanner.java'
    $zxing = Join-Path $stage 'zxing-core-3.5.4.jar'
    Invoke-Step 'curl.exe' @('-fsSL', '--retry', '2', '--max-time', '120',
        'https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.4/core-3.5.4.jar', '-o', $zxing)
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zxing).Hash -ne '71DE5D89341B5FCF5DD89DA7F44E84D825D0E084CDF3EC77C9ABE26B0F0CEB13') {
        throw 'The ZXing dependency checksum did not match.'
    }
    $manifest = Join-Path $PSScriptRoot 'AndroidManifest.xml'
    $unsigned = Join-Path $stage 'unsigned.apk'
    $aligned = Join-Path $stage 'aligned.apk'
    $signed = Join-Path $stage 'signed.apk'

    Invoke-Step (Join-Path $BuildTools 'aapt2.exe') @('link', '-I', $AndroidJar, '--manifest', $manifest, '-o', $unsigned)
    Invoke-Step (Join-Path $javaBin 'javac.exe') @('--release', '8', '-encoding', 'UTF-8', '-classpath', "$AndroidJar;$zxing", '-d', $classes, $java, $scanner)
    $classesJar = Join-Path $stage 'classes.jar'
    Invoke-Step (Join-Path $javaBin 'jar.exe') @('cf', $classesJar, '-C', $classes, '.')
    Invoke-Step (Join-Path $BuildTools 'd8.bat') @('--min-api', '26', '--lib', $AndroidJar, '--output', $stage, $classesJar, $zxing)
    Invoke-Step (Join-Path $javaBin 'jar.exe') @('uf', $unsigned, '-C', $stage, 'classes.dex', '-C', $PSScriptRoot, 'ZXing-LICENSE.txt')
    Invoke-Step (Join-Path $BuildTools 'zipalign.exe') @('-f', '4', $unsigned, $aligned)
    Invoke-Step (Join-Path $BuildTools 'apksigner.bat') @('sign', '--ks', $SigningStore, '--ks-key-alias', 'spikergpt-mobile',
        '--ks-pass', 'env:SPIKERGPT_ANDROID_SIGNING_PASSWORD', '--out', $signed, $aligned)
    Invoke-Step (Join-Path $BuildTools 'apksigner.bat') @('verify', '--verbose', $signed)
    Copy-Item -LiteralPath $signed -Destination $Output -Force
} finally {
    [IO.Directory]::Delete($stage, $true)
}
