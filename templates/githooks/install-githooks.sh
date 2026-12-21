#!/bin/sh
# Cross-platform Git hooks installer for macOS, Linux, and Windows Git Bash.
# Usage:
#   sh .githooks/install-githooks.sh
#   sh .githooks/install-githooks.sh --check-only

set -eu

check_only=0
if [ "$#" -eq 1 ] && [ "$1" = "--check-only" ]; then
    check_only=1
elif [ "$#" -ne 0 ]; then
    printf 'Usage: sh .githooks/install-githooks.sh [--check-only]\n' >&2
    exit 2
fi

repo_root=$(git rev-parse --show-toplevel 2>/dev/null || true)
if [ -z "$repo_root" ]; then
    printf '[ERROR] 当前目录不是有效的 Git 仓库。\n' >&2
    exit 1
fi

hooks_dir="$repo_root/.githooks"
required_hooks="pre-commit post-checkout post-commit post-merge pre-push"

# 由 ue4-collab 按 gitGuard.requireLfs 渲染：1=项目使用 Git LFS，0=不使用
REQUIRE_LFS="{{REQUIRE_LFS}}"

if [ "$REQUIRE_LFS" = "1" ]; then
    if ! command -v git-lfs >/dev/null 2>&1; then
        for d in /opt/homebrew/bin /usr/local/bin; do
            if [ -x "$d/git-lfs" ]; then
                PATH="$PATH:$d"
                export PATH
                break
            fi
        done
    fi

    if ! command -v git-lfs >/dev/null 2>&1; then
        printf '[ERROR] 未在 PATH（含 /opt/homebrew/bin、/usr/local/bin）中找到 git-lfs，请先安装并执行 git lfs install。\n' >&2
        exit 1
    fi
fi

for hook in $required_hooks; do
    hook_path="$hooks_dir/$hook"
    if [ ! -f "$hook_path" ]; then
        printf '[ERROR] 缺少必需的钩子文件：%s\n' "$hook_path" >&2
        exit 1
    fi
    # cmp 只读取原文件，与 tr 并行读取是安全的。
    # shellcheck disable=SC2094
    if ! LC_ALL=C tr -d '\r' < "$hook_path" | cmp -s - "$hook_path"; then
        printf '[ERROR] 钩子文件包含 CR (CRLF) 换行符，会导致 POSIX sh 执行失败：%s\n' "$hook_path" >&2
        exit 1
    fi
done

if [ "$check_only" -eq 1 ]; then
    current_path=$(git -C "$repo_root" config --local --get core.hooksPath 2>/dev/null || true)
    if [ "$current_path" != ".githooks" ]; then
        printf "[ERROR] core.hooksPath 当前为 '%s'（期望 '.githooks'）。请运行：sh .githooks/install-githooks.sh\n" "$current_path" >&2
        exit 1
    fi
    for hook in $required_hooks; do
        hook_path="$hooks_dir/$hook"
        if [ ! -x "$hook_path" ]; then
            printf '[ERROR] 钩子文件缺少可执行权限 (+x)：%s。请运行：sh .githooks/install-githooks.sh\n' "$hook_path" >&2
            exit 1
        fi
    done
    printf '[OK] core.hooksPath = .githooks（含 pre-commit 校验与 4 个 Git LFS 转发钩子，LF 与可执行权限校验通过）\n'
    exit 0
fi

for hook in $required_hooks install-githooks.sh; do
    if [ -f "$hooks_dir/$hook" ]; then
        chmod +x "$hooks_dir/$hook"
    fi
done

git -C "$repo_root" config --local core.hooksPath .githooks

verified_path=$(git -C "$repo_root" config --local --get core.hooksPath 2>/dev/null || true)
if [ "$verified_path" != ".githooks" ]; then
    printf "[ERROR] 校验失败：core.hooksPath='%s'\n" "$verified_path" >&2
    exit 1
fi

printf '[OK] 已启用仓库 Git Hooks：core.hooksPath = %s\n' "$verified_path"
printf '     - pre-commit    : 拦截残留/成品/凭据/越界 Cook 产物/规则超 24KB/LFS 漏跟踪\n'
if [ "$REQUIRE_LFS" != "1" ]; then
    printf '     - LFS 转发钩子  : 项目未启用 Git LFS（requireLfs=false），转发钩子为空操作\n'
    exit 0
fi
printf '     - post-checkout : 转发至 git lfs post-checkout\n'
printf '     - post-commit   : 转发至 git lfs post-commit\n'
printf '     - post-merge    : 转发至 git lfs post-merge\n'
printf '     - pre-push      : 转发至 git lfs pre-push\n'
