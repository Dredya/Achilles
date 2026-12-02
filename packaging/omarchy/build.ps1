# Builds the Linux (Omarchy / Arch) version of this fork inside Docker.
# Run from anywhere:  powershell -ExecutionPolicy Bypass -File packaging\omarchy\build.ps1
# Result: release\omarchy\  (copy that folder to the Linux machine, see README.txt inside)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$out = Join-Path $repo 'release\omarchy'
New-Item -ItemType Directory -Force $out | Out-Null

docker build -t t3code-omarchy-builder $PSScriptRoot
if ($LASTEXITCODE) { exit $LASTEXITCODE }

docker run --rm `
  -v "${repo}:/src:ro" `
  -v "${out}:/out" `
  -v t3code-omarchy-work:/work `
  t3code-omarchy-builder bash /src/packaging/omarchy/build-in-container.sh
exit $LASTEXITCODE
