#Requires -Version 5.1
param(
    [string]$Out = "kcode.exe",
    [string]$Version = "0.1.0"
)

$ErrorActionPreference = "Stop"

Push-Location $PSScriptRoot
try {
    $env:GOPROXY = "off"
    $env:CGO_ENABLED = "0"
    Write-Host "Building $Out (Go zero-dependency offline build)..." -ForegroundColor Cyan
    & go build -trimpath -ldflags "-s -w -X main.version=$Version" -o $Out ./cmd/kcode
    if ($LASTEXITCODE -ne 0) {
        throw "go build failed with exit code $LASTEXITCODE"
    }
    $info = Get-Item $Out
    $mb = [math]::Round($info.Length / 1MB, 2)
    Write-Host "Built $Out ($mb MB) successfully." -ForegroundColor Green
} finally {
    Pop-Location
}
