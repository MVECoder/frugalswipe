# Installs the newest release over this folder and restarts the service.
# Data, config.json, .venv and saved secrets stay. In a git clone it runs "git pull" instead.
# Add -WhatIf to see what would be done without changing anything.
[CmdletBinding(SupportsShouldProcess)]
param([string]$TaskName = 'FrugalSwipe')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$manifest = Join-Path $root 'extension\manifest.json'
$before = [version](Get-Content $manifest -Raw | ConvertFrom-Json).version
$clone = Test-Path (Join-Path $root '.git')
$temp = $null

if (-not $clone) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $releases = Invoke-RestMethod 'https://api.github.com/repos/MVECoder/frugalswipe/releases?per_page=20' -Headers @{ 'User-Agent' = 'frugalswipe' }
    $release = $releases | Where-Object { -not $_.draft -and $_.tag_name -match '^v\d+\.\d+\.\d+$' } |
        Sort-Object { [version]$_.tag_name.Substring(1) } -Descending | Select-Object -First 1
    if (-not $release -or [version]$release.tag_name.Substring(1) -le $before) { Write-Host "Version $before is the newest."; return }
    $asset = $release.assets | Where-Object { $_.name -eq "frugalswipe-$($release.tag_name.Substring(1)).zip" }
    if (-not $asset) { throw "Release $($release.tag_name) has no download." }
}
$what = if ($clone) { 'git pull' } else { "install $($release.tag_name) over $before" }
if (-not $PSCmdlet.ShouldProcess($root, "$what and restart the service")) { return }

if (-not $clone) { # download and check before the service is stopped
    $temp = Join-Path ([IO.Path]::GetTempPath()) "frugalswipe-$([guid]::NewGuid())"
    New-Item -ItemType Directory $temp | Out-Null
    $zip = Join-Path $temp 'release.zip'
    Invoke-WebRequest $asset.browser_download_url -OutFile $zip -UseBasicParsing
    if ($asset.digest -and $asset.digest -ne "sha256:$((Get-FileHash $zip -Algorithm SHA256).Hash.ToLower())") { throw 'The download is damaged. Nothing was changed.' }
    Expand-Archive $zip (Join-Path $temp 'files')
    $new = Join-Path $temp 'files\frugalswipe'
    if (-not (Test-Path (Join-Path $new 'extension\manifest.json'))) { throw 'The download is not a FrugalSwipe release. Nothing was changed.' }
}

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) { Stop-ScheduledTask -TaskName $TaskName }
try {
    if ($clone) {
        git -C $root pull --ff-only
        if ($LASTEXITCODE) { throw 'git pull failed.' }
    }
    else { Copy-Item (Join-Path $new '*') $root -Recurse -Force }
    & (Join-Path $root 'scripts\setup.ps1')
}
finally {
    if ($task) { Start-ScheduledTask -TaskName $TaskName }
    if ($temp) { Remove-Item $temp -Recurse -Force }
}
$after = (Get-Content $manifest -Raw | ConvertFrom-Json).version
Write-Host "Version $after is installed. Open the extension and press Reload."
if (-not $task) { Write-Host 'The service is not a logon task here: restart it yourself.' }
