#requires -Version 5.1
<#
结构校验 + 全量测试（scripts/verify-all.sh 的 Windows PowerShell 版本）。
约定：presets/ composer/ teams/ 下每个带 package.json 的目录都是一个自包含的 DSH bundle，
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
if (-not $npm) { Write-Host 'FAIL: npm was not found on PATH'; exit 1 }

$failed = $false
foreach ($category in 'presets', 'composer', 'teams') {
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
                $output = & $npm test --silent 2>&1 | Out-String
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
