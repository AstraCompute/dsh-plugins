#requires -Version 5.1
<#
把 GitHub 加速器（Watt Toolkit / Steam++ 等）的根证书导出成 PEM，并用 NODE_EXTRA_CA_CERTS 交给 Node。

为什么需要：DSH 的 host、web_fetch、插件管理器、pnpm 都走 Node 的 TLS 栈，默认只信自带的 Mozilla CA；
加速器用 hosts 把 github.com / api.github.com 指到 127.0.0.1，再用自己的根证书签发证书。
Windows 证书 store 信它，Node 不信，于是报 UNABLE_TO_VERIFY_LEAF_SIGNATURE / fetch failed。

只改用户级环境变量，不改系统证书 store，不碰机器级设置。
用法（仓库根目录）：
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\export-steamtools-ca.ps1
  可选：-SubjectLike '*Clash*'   -OutPath <pem 路径>   -NoSetx
之后完全退出并重新启动 DeepSeek Harness；加速器更新证书后重跑一次。
#>
param(
    [string]$SubjectLike = '*SteamTools*',
    [string]$OutPath = '',
    [switch]$NoSetx
)
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($OutPath)) {
    $OutPath = Join-Path $env:LOCALAPPDATA 'dsh-node-extra-ca\github-accelerator-root-ca.pem'
}

$found = @()
foreach ($storeName in 'Root', 'CA') {
    foreach ($location in 'LocalMachine', 'CurrentUser') {
        $store = New-Object System.Security.Cryptography.X509Certificates.X509Store($storeName, $location)
        try {
            $store.Open('ReadOnly')
            $found += @($store.Certificates | Where-Object { $_.Subject -like $SubjectLike })
        }
        finally { $store.Close() }
    }
}
$certs = @($found | Sort-Object Thumbprint -Unique)
if ($certs.Count -eq 0) {
    Write-Host "未找到 Subject 匹配 '$SubjectLike' 的证书。"
    Write-Host '先确认 hosts 里有 github 条目（被加速器劫持），再用 -SubjectLike 指定加速器根证书，例如 *SteamTools*、*Clash*。'
    exit 1
}

$sb = New-Object System.Text.StringBuilder
foreach ($cert in $certs) {
    [void]$sb.AppendLine('-----BEGIN CERTIFICATE-----')
    $b64 = [Convert]::ToBase64String($cert.RawData)
    [void]$sb.AppendLine(([regex]::Replace($b64, '.{1,64}', "$&`n")).TrimEnd("`n"))
    [void]$sb.AppendLine('-----END CERTIFICATE-----')
    Write-Host "导出：$($cert.Subject)  指纹 $($cert.Thumbprint)  有效期至 $($cert.NotAfter)"
}
$dir = Split-Path -Parent $OutPath
if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
[System.IO.File]::WriteAllText($OutPath, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
Write-Host "PEM：$OutPath"

if (-not $NoSetx) {
    & setx.exe NODE_EXTRA_CA_CERTS $OutPath | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "setx 失败（exit $LASTEXITCODE）" }
    Write-Host "已设置用户环境变量 NODE_EXTRA_CA_CERTS=$OutPath"
    Write-Host '已打开的 DeepSeek Harness 不会继承新变量：完全退出后重新启动即可。'
}
exit 0
