#requires -Version 5.1
<#
Cold-start regression loop for the Host half's HTTP route (Windows port of test/coldstart.sh).

Boots a throwaway Harness profile (shipped web template + this plugin, linked) in its own
DSH_HOME, waits for the listener, and sends the exact request the settings page sends on
load: `POST /dsh-team-model {"action":"read"}`.

The point is the boot path, which `node --test` cannot reach: rows are started in tree order
without waiting for async inits, so a plugin that reads `ctx.get("webServer")` once while
apply() runs can see nothing, never register its route, and answer 405 from the static
fallback until it is recomposed.

Usage: powershell -NoProfile -File test/coldstart.ps1
       (env: DSH=<dsh.cmd path>, DSH_HOME=<scratch home>, PROFILE=<name>)
Exit: 0 when the route answers 200 with a JSON envelope, 1 otherwise, 2 when DSH cannot be found.
#>
param(
  [string]$DSH = $env:DSH,
  [string]$DSH_HOME = $env:DSH_HOME,
  [string]$PROFILE = $env:PROFILE
)
$ErrorActionPreference = 'Continue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$PluginDir = Split-Path -Parent $PSScriptRoot
if (-not $PROFILE) { $PROFILE = 'teammodel' }
if (-not $DSH_HOME) { $DSH_HOME = Join-Path $env:TEMP 'dsh-team-model-coldstart' }

# Locate the launcher: explicit DSH=, then PATH, then the two standard desktop install dirs.
if (-not $DSH) {
  $onPath = Get-Command dsh.cmd -ErrorAction SilentlyContinue
  if (-not $onPath) { $onPath = Get-Command dsh -ErrorAction SilentlyContinue }
  if ($onPath) { $DSH = $onPath.Source }
}
if (-not $DSH) {
  $candidates = @()
  if ($env:LOCALAPPDATA) { $candidates += Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd' }
  if ($env:ProgramFiles) { $candidates += Join-Path $env:ProgramFiles 'DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd' }
  $DSH = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $DSH -or -not (Test-Path -LiteralPath $DSH)) {
  Write-Host "coldstart: dsh launcher not found (set DSH=<path to dsh.cmd>)" -ForegroundColor Red
  exit 2
}

$Log = [IO.Path]::GetTempFileName() + '.log'
$Err = [IO.Path]::GetTempFileName() + '.err'
$Body = [IO.Path]::GetTempFileName() + '.body'
$Proc = $null

function Stop-Tree([System.Diagnostics.Process]$p) {
  if (-not $p) { return }
  try {
    if (-not $p.HasExited) {
      # dsh.cmd is a cmd.exe that owns the Electron child: end the whole tree, not the wrapper.
      & taskkill.exe /pid $p.Id /T /F 2>$null | Out-Null
    }
  } catch { }
  try { $p.WaitForExit(5000) | Out-Null } catch { }
}

try {
  New-Item -ItemType Directory -Force -Path $DSH_HOME | Out-Null
  if (-not (Test-Path -LiteralPath (Join-Path $DSH_HOME "profiles\$PROFILE\package.json"))) {
    & $DSH --profile $PROFILE --from-default-profile web --dump-config 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
      # A closed pipe can report a non-zero code although the profile was written: trust the file.
      if (-not (Test-Path -LiteralPath (Join-Path $DSH_HOME "profiles\$PROFILE\package.json"))) {
        Write-Host 'coldstart: could not create the throwaway profile' -ForegroundColor Red
        exit 2
      }
    }
    & $DSH plugin --profile $PROFILE add "link:$PluginDir" 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
      Write-Host 'coldstart: could not link the plugin into the throwaway profile' -ForegroundColor Red
      exit 2
    }
  }

  # Fresh state on every run: the document must not carry anything over.
  Remove-Item -LiteralPath (Join-Path $DSH_HOME 'team-model') -Recurse -Force -ErrorAction SilentlyContinue

  Push-Location $env:TEMP
  try {
    $Proc = Start-Process -FilePath $DSH -ArgumentList @('--profile', $PROFILE, '--no-open', '--port', '0') `
      -RedirectStandardOutput $Log -RedirectStandardError $Err -PassThru -NoNewWindow
  } finally { Pop-Location }

  # Wait for the listener: the web app prints its URL (with the launch token) once the port is bound.
  $Entry = $null
  for ($attempt = 0; $attempt -lt 150; $attempt++) {
    $text = Get-Content -LiteralPath $Log -Raw -ErrorAction SilentlyContinue
    if ($text -and $text -match '(http://127\.0\.0\.1:\d+/?\S*)') { $Entry = $Matches[1]; break }
    if ($Proc.HasExited) { break }
    Start-Sleep -Milliseconds 200
  }
  if (-not $Entry) {
    Write-Host 'coldstart: the throwaway Harness did not announce a URL' -ForegroundColor Red
    Get-Content -LiteralPath $Log, $Err -ErrorAction SilentlyContinue | Select-Object -Last 40 | ForEach-Object { Write-Host "  $_" }
    exit 1
  }
  $Url = $Entry -replace '^(http://[^/]*).*', '$1'

  # Sign in the way the printed URL does: the launch token is exchanged for the session cookie.
  $null = Invoke-WebRequest -Uri $Entry -UseBasicParsing -SessionVariable Jar -ErrorAction Stop

  # The first probe runs as soon as the page could load. 405 = no route owns the path (static
  # fallback answered); 401 = the route is there and admission is asking for the cookie.
  $Anon = try {
    (Invoke-WebRequest -Uri "$Url/dsh-team-model" -Method Post -ContentType 'application/json' -Body '{"action":"read"}' -UseBasicParsing -ErrorAction Stop).StatusCode
  } catch { [int]$_.Exception.Response.StatusCode }
  $Status = 0
  try {
    $resp = Invoke-WebRequest -Uri "$Url/dsh-team-model" -Method Post -ContentType 'application/json' `
      -Headers @{ origin = $Url } -Body '{"action":"read"}' -UseBasicParsing -WebSession $Jar -ErrorAction Stop
    $Status = [int]$resp.StatusCode
    Set-Content -LiteralPath $Body -Value $resp.Content -Encoding UTF8
  } catch {
    $Status = [int]$_.Exception.Response.StatusCode
    Set-Content -LiteralPath $Body -Value '' -Encoding UTF8
  }

  Write-Host "coldstart: $Url  POST /dsh-team-model -> $Status (anonymous: $Anon)"
  $bodyText = Get-Content -LiteralPath $Body -Raw -ErrorAction SilentlyContinue
  if ($bodyText) { Write-Host ('  body: ' + $bodyText.Substring(0, [Math]::Min(300, $bodyText.Length))) }
  Write-Host '  team-model log lines:'
  Get-Content -LiteralPath $Log, $Err -ErrorAction SilentlyContinue | Select-String -Pattern 'team-model' | Select-Object -First 12 | ForEach-Object { Write-Host ('    ' + $_.Line) }

  if ($Status -eq 200 -and $bodyText -match '"ok":true') {
    Write-Host 'coldstart: PASS' -ForegroundColor Green
    exit 0
  }
  Write-Host 'coldstart: FAIL' -ForegroundColor Red
  exit 1
}
finally {
  Stop-Tree $Proc
  Remove-Item -LiteralPath $Log, $Err, $Body -Force -ErrorAction SilentlyContinue
}
