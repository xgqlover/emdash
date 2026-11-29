#!/bin/bash
# [XG-CUSTOM] 打包前检查：不干净就别打包（防漏改动 / 防打包别人半成品）
# 用法: bash scripts/xg-pre-package.sh [--force]
#       XG_SKIP_NET_CHECK=1 bash scripts/xg-pre-package.sh   # 完全不走网（离线打包）
#       XG_NET_TIMEOUT_S=30  ...                             # 单条网络命令的硬上限（默认 30 秒）
#       XG_NET_ALWAYS_TRY=1  ...                             # ① 失败后仍试 ③（默认跳过第二次等待）
#       XG_ALLOW_AHEAD=1     ...                             # 本地落后/分叉镜像时仍打包（只放宽 ①，不动 ② 脏树）
#
# [XG-CUSTOM 2026-11-29] ① 口径修正：**本地领先镜像不算错**。本地打包是常态，fork 镜像是事后同步；
#   原来"LOCAL != REMOTE 就失败"逼出 `XG_ALLOW_DIRTY=1`，而它是 `--force`、会连 ② 脏树闸一起关掉
#   ⇒ "领先打包"和"带 WIP 打包"被绑成一个开关。现在：领先=警告；落后/分叉=失败；
#   确实要跨越落后/分叉，用独立的 `XG_ALLOW_AHEAD=1`，不碰 ②。
# 退出码: 0 = 可以打包；1 = 不可以（**网络失败不算"不可以"**，只警告）
#
# [XG-CUSTOM 2026-10-12] 稳定性加固：**本脚本里的两条网络命令必须有超时，且失败只警告、不阻断打包**
#   （本地打包不需要远端）。判据：把远端临时指到黑洞 ⇒ ≤30 秒返回且仍能继续打包。
#   · `GIT_TERMINAL_PROMPT=0`：没凭据时直接失败，**不弹交互提示**（卡住的一个来源）；
#   · `GIT_HTTP_LOW_SPEED_LIMIT/TIME`：**在超时之前**先按"低速"掐断（挂住 = 0 字节/秒，
#     10 秒就 abort，比硬 timeout 更早、且能穿透到 libcurl 的连接阶段）；
#   · `timeout -k 2 ${XG_NET_TIMEOUT_S:-30}`：兜底硬上限（`-k 2` = TERM 后再 2 秒 KILL，
#     防"TERM 不理"的进程把 30 秒变成更久）；
#   · `XG_SKIP_NET_CHECK=1`：明口，直接跳过网络步骤（离线打包）。
set -uo pipefail
FORCE="${1:-}"
cd "$(dirname "$0")/.." || exit 1
fail=0
export GIT_TERMINAL_PROMPT=0
export GIT_HTTP_LOW_SPEED_LIMIT="${GIT_HTTP_LOW_SPEED_LIMIT:-1}"
export GIT_HTTP_LOW_SPEED_TIME="${GIT_HTTP_LOW_SPEED_TIME:-10}"
NET_TO="${XG_NET_TIMEOUT_S:-30}"
NET_DEAD=0   # ① 超时/失败 ⇒ ③ 不再等第二次（否则一次离线打包要白等 2×NET_TO）
echo "=== xg 打包前检查 ==="
LOCAL=$(git rev-parse HEAD 2>/dev/null)
if [ "${XG_SKIP_NET_CHECK:-}" = "1" ]; then
  echo "① 远端一致性：**XG_SKIP_NET_CHECK=1 ⇒ 跳过网络检查**（离线打包；后果：只证明本地 HEAD = ${LOCAL:0:9}）"
  REMOTE=""
else
  REMOTE=$(timeout -k 2 "$NET_TO" git ls-remote --heads xgqlover main 2>/dev/null | cut -f1)
fi
echo "① 本地 HEAD = ${LOCAL:0:9}"
echo "  镜像 main = ${REMOTE:0:9}"
if [ -z "$REMOTE" ]; then
  echo "  ⚠️ 读不到镜像（网络/代理问题或超时 ${NET_TO}s），**跳过一致性检查**（网络失败不阻断本地打包）"; NET_DEAD=1
elif [ "$LOCAL" = "$REMOTE" ]; then
  echo "  ✅ 与镜像一致"
else
  # 判先后需要远端 commit 在本地对象库里；ls-remote 不拉对象，缺就补一次 fetch
  if ! git cat-file -e "${REMOTE}^{commit}" 2>/dev/null; then
    timeout -k 2 "$NET_TO" git fetch -q xgqlover main 2>/dev/null || true
  fi
  if git cat-file -e "${REMOTE}^{commit}" 2>/dev/null; then
    read -r AHEAD BEHIND < <(git rev-list --left-right --count "${LOCAL}...${REMOTE}")
    if [ "${AHEAD:-0}" -gt 0 ] && [ "${BEHIND:-0}" -eq 0 ]; then
      echo "  ⚠️ 本地领先镜像 $AHEAD 个提交（本地打包常态，不拦；要同步 fork 时再 push）"
    elif [ "${AHEAD:-0}" -eq 0 ] && [ "${BEHIND:-0}" -gt 0 ]; then
      if [ "${XG_ALLOW_AHEAD:-}" = "1" ]; then
        echo "  ⚠️ 本地落后镜像 $BEHIND 个提交（XG_ALLOW_AHEAD=1 放行；② 脏树仍然会查）"
      else
        echo "  ❌ 本地落后镜像 $BEHIND 个提交 → 先 pull/变基对齐；确认要以旧基线打包加 XG_ALLOW_AHEAD=1"
        fail=1
      fi
    else
      if [ "${XG_ALLOW_AHEAD:-}" = "1" ]; then
        echo "  ⚠️ 与镜像分叉（领先 $AHEAD / 落后 $BEHIND），XG_ALLOW_AHEAD=1 放行；② 脏树仍然会查"
      else
        echo "  ❌ 与镜像分叉（领先 $AHEAD / 落后 $BEHIND）→ 先对齐；确认要打加 XG_ALLOW_AHEAD=1"
        fail=1
      fi
    fi
  else
    echo "  ⚠️ 镜像提交 ${REMOTE:0:9} 不在本地对象库、fetch 也没拿到 ⇒ 无法判先后，只警告"
  fi
fi
echo "② 未提交改动（忽略 *.bak-*）"
DIRTY=$(git status --porcelain 2>/dev/null | grep -v '\.bak-' || true)
if [ -n "$DIRTY" ]; then
  echo "  ❌ 有未提交改动 —— 打包读的是【已提交】的代码，这些进不去包："
  echo "$DIRTY" | sed 's/^/     /'
  echo "     → 让改动方 commit + push，或由你代为提交"
  fail=1
else echo "  ✅ 干净"; fi
echo "③ 上游落后情况（仅供参考，不影响打包）"
# 同样要超时：这条也走网（2026-10-12 加固，见文件头）。
# `XG_NET_ALWAYS_TRY=1` 可强制在 ① 失败后仍试这一条（要 "早就返回" 就别设，默认跳过）。
if [ "${XG_SKIP_NET_CHECK:-}" = "1" ]; then
  echo "  （XG_SKIP_NET_CHECK=1，跳过）"
elif [ "$NET_DEAD" = "1" ] && [ "${XG_NET_ALWAYS_TRY:-}" != "1" ]; then
  echo "  （① 已经读不到远端 ⇒ 跳过，不再白等一个超时 ${NET_TO}s；要强试加 XG_NET_ALWAYS_TRY=1）"
elif timeout -k 2 "$NET_TO" git fetch origin main -q 2>/dev/null; then
  echo "  落后上游 $(git rev-list --count HEAD..origin/main 2>/dev/null) 个提交"
else
  echo "  （取不到上游 / 超时 ${NET_TO}s，跳过 —— 不影响打包）"
fi
VER=$(node -p "require('./apps/emdash-desktop/package.json').version" 2>/dev/null || echo "?")
echo "④ 当前版本号: $VER"

# [XG-CUSTOM 2026-11-17] 版本号必须 +1（CUSTOMIZATIONS.md 记的惯例，之前我漏了 4 次）
#   判据：release/.last-shipped-version 记「上一次真正产出给用户装的版本」；
#         当前版本 == 它 ⇒ 拒绝打包（否则你装到的是"同号不同内容"的包，分不清）
SHIPPED_FILE="apps/emdash-desktop/release/.last-shipped-version"
if [ -f "$SHIPPED_FILE" ]; then
  SHIPPED="$(cat "$SHIPPED_FILE" 2>/dev/null | tr -d ' \n')"
  if [ -n "$SHIPPED" ] && [ "$SHIPPED" = "$VER" ] && [ "${XG_ALLOW_SAME_VERSION:-}" != "1" ]; then
    echo "   ❌ 版本号未 +1：当前 $VER = 上次产物 $SHIPPED"
    echo "      → 先改 apps/emdash-desktop/package.json 的 version（+1），再打包"
    echo "      → 确实要重打同版本，加 XG_ALLOW_SAME_VERSION=1"
    fail=1
  elif [ -n "$SHIPPED" ]; then
    echo "   ✅ 版本号已推进：$SHIPPED → $VER"
  fi
else
  echo "   · 首次记录产物版本（写入 $SHIPPED_FILE）"
  mkdir -p "$(dirname "$SHIPPED_FILE")"; echo "$VER" > "$SHIPPED_FILE"
fi
if [ "${fail}" = "1" ] && [ "${FORCE}" != "--force" ]; then
  echo "=== ❌ 不建议现在打包（API 调用脚本传 --force 可强行继续）==="; exit 1
fi
echo "=== ✅ 可以打包（bash scripts/xg-pre-package.sh 通过）==="
