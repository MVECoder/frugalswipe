# Creates the Python environment in .venv and installs what the service needs.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$python = Join-Path $root '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) {
    if (Get-Command py -ErrorAction SilentlyContinue) { & py -3 -m venv (Join-Path $root '.venv') }
    else { & python -m venv (Join-Path $root '.venv') }
    if (-not (Test-Path $python)) { throw 'Could not create .venv. Install Python 3.11 or newer from python.org.' }
}
& $python -c 'import sys; sys.exit(sys.version_info < (3, 11))'
if ($LASTEXITCODE) { throw 'Python 3.11 or newer is needed.' }
& $python -m pip install --quiet --disable-pip-version-check -r (Join-Path $root 'requirements.txt')
if ($LASTEXITCODE) { throw 'pip install failed.' }
Write-Host 'Ready. Next: scripts\install-task.ps1'
