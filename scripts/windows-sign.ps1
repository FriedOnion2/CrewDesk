param([switch]$VerifyOnly,[string]$Directory)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
$thumb = ([string]$env:CREWDESK_SIGN_THUMBPRINT).Replace(" ","").ToUpperInvariant()
if ($thumb -notmatch '^[A-F0-9]{40}$') { throw "Set CREWDESK_SIGN_THUMBPRINT to the expected Windows code-signing certificate thumbprint." }
$version = (Get-Content package.json -Raw -Encoding UTF8 | ConvertFrom-Json).version
if (!$Directory) { $Directory = "release/signed-$version" }
function Confirm-CrewSignature([string]$Path) {
  $sig = Get-AuthenticodeSignature -LiteralPath $Path
  if ($sig.Status -ne "Valid" -or $sig.SignatureType -ne "Authenticode" -or $sig.SignerCertificate.Thumbprint -ne $thumb -or !$sig.TimeStamperCertificate) {
    throw "Authenticode verification failed for $Path ($($sig.Status)). Check signer identity, certificate chain and timestamp."
  }
  Write-Output "Verified signature $Path"
}
if (!$VerifyOnly) {
  if ($Directory -ne "release/signed-$version" -or (Test-Path -LiteralPath $Directory)) { throw "Use a fresh signed output directory for this version." }
  $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Where-Object Thumbprint -eq $thumb | Select-Object -First 1
  if (!$cert -or !$cert.HasPrivateKey -or !$cert.Verify()) { throw "A trusted code-signing certificate with private key in CurrentUser\My is required." }
  $tool = (Get-Command signtool.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
  npm.cmd run build
  if ($LASTEXITCODE) { throw "Build failed" }
  & $tool sign /sha1 $thumb /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 out\updater\CrewDeskUpdater.exe
  if ($LASTEXITCODE) { throw "Updater signing failed" }
  Confirm-CrewSignature "out\updater\CrewDeskUpdater.exe"
  node scripts/signed-build.mjs
  if ($LASTEXITCODE) { throw "Signed build failed" }
}
$product = (Get-Content package.json -Raw -Encoding UTF8 | ConvertFrom-Json).build.productName
$targets = @("$product.exe","resources/CrewDeskUpdater.exe")
foreach ($name in $targets) { Confirm-CrewSignature (Join-Path "$Directory/win-unpacked" $name) }
foreach ($name in @("CrewDesk-Setup-$version.exe","CrewDesk-$version-portable.exe")) { Confirm-CrewSignature (Join-Path $Directory $name) }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead((Resolve-Path "$Directory/CrewDesk-$version-win-x64.zip").Path)
try {
  foreach ($name in $targets) {
    $entries = @($archive.Entries | Where-Object FullName -eq $name)
    if ($entries.Count -ne 1) { throw "Expected one signed copy of $name in ZIP" }
    $stream = $entries[0].Open()
    try { $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash } finally { $stream.Dispose() }
    if ($hash -ne (Get-FileHash -LiteralPath "$Directory/win-unpacked/$name" -Algorithm SHA256).Hash) { throw "ZIP mismatch for $name" }
  }
} finally { $archive.Dispose() }
