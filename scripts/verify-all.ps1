#requires -Version 5.1
<#
结构校验 + 全量测试（scripts/verify-all.sh 的 Windows PowerShell 版本）。
约定：presets/ composer/ teams/ guards/ 下每个带 package.json 的目录都是一个自包含的 DSH bundle，
必须有 package.json(含 dsh.bundle.patch) / cordis.patch.yml / README.md / LICENSE；
声明了 test 脚本的插件会在这里逐个运行 npm test。

用法：powershell -NoProfile -File scripts/verify-all.ps1   （或 pwsh -File ...）
退出码 0 = 全部通过。
#>
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

$npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $npm) { $npm = (Get-Command npm -ErrorAction SilentlyContinue | Select-Object -First 1).Source }
# 没有 npm 时改用 DSH 自带的 Node 运行时直接跑各插件的 test 脚本（Desktop 用户的机器上通常只有这一份 Node）。
$node = $null
if (-not $npm) {
    $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
    $runtimeRoots = @($env:DSH_PRIMARY_RUNTIME, (Join-Path $dshHome 'dsh-runtimes\dsh-primary-runtime')) | Where-Object { $_ } | Select-Object -Unique
    foreach ($root in $runtimeRoots) {
        $candidate = Join-Path $root 'dependencies\node\bin\node.exe'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { $node = $candidate; break }
    }
    if (-not $node) { Write-Host 'FAIL: neither npm nor the DSH bundled Node was found (set DSH_PRIMARY_RUNTIME or install Node.js)'; exit 1 }
    Write-Host "npm not found on PATH; using the DSH bundled Node: $node"
    $env:PATH = (Split-Path -Parent $node) + ';' + $env:PATH
}

$failed = $false
# 与 verify-all.sh 保持同一组分类（guards/ 自 2026-12-24 起承载 dsh-default-preset-guard）。
foreach ($category in 'presets', 'composer', 'teams', 'guards') {
    if (-not (Test-Path -LiteralPath $category -PathType Container)) { continue }
    $packages = Get-ChildItem -LiteralPath $category -Directory | Sort-Object Name
    foreach ($pkg in $packages) {
        $pkgPath = $pkg.FullName
        $manifestPath = Join-Path $pkgPath 'package.json'
        if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { continue }
        $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $name = [string]$manifest.name
        $ok = $true

        foreach ($file in 'package.json', 'cordis.patch.yml', 'README.md', 'LICENSE') {
            if (-not (Test-Path -LiteralPath (Join-Path $pkgPath $file) -PathType Leaf)) {
                Write-Host "FAIL  ${name}: 缺少 $file"
                $ok = $false
            }
        }

        $patch = $null
        if ($manifest.dsh -and $manifest.dsh.bundle) { $patch = $manifest.dsh.bundle.patch }
        if ([string]::IsNullOrWhiteSpace([string]$patch)) {
            Write-Host "FAIL  ${name}: package.json 缺少 dsh.bundle.patch"
            $ok = $false
        }
        elseif (-not (Test-Path -LiteralPath (Join-Path $pkgPath ([string]$patch)) -PathType Leaf)) {
            Write-Host "FAIL  ${name}: dsh.bundle.patch 指向的 $patch 不存在"
            $ok = $false
        }

        $hasTest = $false
        if ($manifest.scripts) {
            $hasTest = @($manifest.scripts.PSObject.Properties.Name) -contains 'test'
        }
        if ($hasTest) {
            Push-Location -LiteralPath $pkgPath
            try {
                # Windows PowerShell 5.1 turns native stderr into error records; merge and
                # decide by the exit code, like the bash original (`npm test --silent`).
                if ($npm) {
                    $output = & $npm test --silent 2>&1 | Out-String
                }
                else {
                    # Bundled-Node path: run the package's own test script through cmd.exe, which
                    # hands globs such as test/*.test.mjs to `node --test` unexpanded (Node >= 21).
                    $output = & cmd.exe /c ([string]$manifest.scripts.test) 2>&1 | Out-String
                }
                $code = $LASTEXITCODE
            }
            finally {
                Pop-Location
            }
            if ($code -eq 0) {
                Write-Host "PASS  ${name}: npm test"
            }
            else {
                Write-Host "FAIL  ${name}: npm test"
                $tail = ($output -split "`r?`n" | Select-Object -Last 25) -join "`n"
                if ($tail) { Write-Host $tail }
                $ok = $false
            }
        }
        else {
            Write-Host "WARN  ${name}: 没有 test 脚本"
        }

        if ($ok) { Write-Host "OK    $name" } else { $failed = $true }
    }
}

if ($failed) { Write-Host 'SOME FAILED'; exit 1 }
Write-Host 'ALL OK'
exit 0
