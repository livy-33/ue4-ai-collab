param(
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'

$repoRoot = (& git rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($repoRoot)) {
    throw '当前目录不是有效的 Git 仓库。'
}
$repoRoot = $repoRoot.Trim()

$hooksDir = Join-Path $repoRoot '.githooks'
$requiredHooks = @('pre-commit', 'post-checkout', 'post-commit', 'post-merge', 'pre-push', 'install-githooks.sh')

foreach ($hook in $requiredHooks) {
    $hookPath = Join-Path $hooksDir $hook
    if (-not (Test-Path -LiteralPath $hookPath)) {
        throw "缺少必需的钩子文件：$hookPath"
    }
    $rawBytes = [System.IO.File]::ReadAllBytes($hookPath)
    if ($rawBytes -contains 13) {
        throw "钩子文件包含 CR (CRLF) 换行符，会导致 POSIX sh 执行失败：$hookPath"
    }
}

# 由 ue4-collab 按 gitGuard.requireLfs 渲染：1=项目使用 Git LFS，0=不使用
$requireLfs = '{{REQUIRE_LFS}}'
if ($requireLfs -eq '1') {
    $gitLfs = Get-Command git-lfs -ErrorAction SilentlyContinue
    if (-not $gitLfs) {
        throw '未在 PATH 中找到 git-lfs，请先安装并执行 git lfs install。'
    }
}

$currentPath = (& git -C $repoRoot config --local --get core.hooksPath 2>$null)
if ($CheckOnly) {
    if ($currentPath -ne '.githooks') {
        throw "core.hooksPath 当前为 '$currentPath'（期望 '.githooks'）。请运行：powershell -ExecutionPolicy Bypass -File .githooks\Install-GitHooks.ps1"
    }
    Write-Host "[OK] core.hooksPath = .githooks（含 pre-commit 校验与 4 个 Git LFS 转发钩子，LF 换行符校验通过）"
    exit 0
}

& git -C $repoRoot config --local core.hooksPath .githooks
if ($LASTEXITCODE -ne 0) {
    throw '设置 git config core.hooksPath 失败。'
}

$verifiedPath = (& git -C $repoRoot config --local --get core.hooksPath).Trim()
if ($verifiedPath -ne '.githooks') {
    throw "校验失败：core.hooksPath='$verifiedPath'"
}

Write-Host "[OK] 已启用仓库 Git Hooks：core.hooksPath = $verifiedPath"
Write-Host "     - pre-commit    : 拦截残留/成品/凭据/越界 Cook 产物/规则超 24KB/LFS 漏跟踪"
if ($requireLfs -ne '1') {
    Write-Host "     - LFS 转发钩子  : 项目未启用 Git LFS（requireLfs=false），转发钩子为空操作"
    exit 0
}
Write-Host "     - post-checkout : 转发至 git lfs post-checkout"
Write-Host "     - post-commit   : 转发至 git lfs post-commit"
Write-Host "     - post-merge    : 转发至 git lfs post-merge"
Write-Host "     - pre-push      : 转发至 git lfs pre-push"
