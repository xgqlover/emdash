#!/bin/bash
# [XG-CUSTOM] 2026-10-05 —— 本机 AppImage 打包**唯一推荐入口** —— 顺手堵上「静默缺包」这条坑。
#
# 为什么需要它（2026-10-05 我自己真踩了，且**差点装上一份启动即崩的包**）：
#   electron-builder 26 的包管理器探测（`app-builder-lib/out/node-module-collector/packageManager.js`）
#   顺序是 ① app 目录 `package.json#packageManager` → ② app 目录的 lockfile
#          → ③ 环境变量 `npm_config_user_agent` / `npm_execpath` → ④ 兜底 npm。
#   `apps/emdash-desktop/` 里既没有 `packageManager` 字段也没有 lockfile；而**直接调
#   `../../node_modules/.bin/electron-builder`**（老 OPS 里那条命令）时 UA 里没有 pnpm
#   ⇒ 走 **npm** 收集器 ⇒ 30 个直接依赖全报 `cannot find path for dependency …@undefined`
#   ⇒ asar 顶层 node_modules **561 → 168**、整包小 131MB（`@emdash/core`、原生 `.node` 全没了）。
#   实测对照：带 pnpm UA 重打 → 顶层 **561 = 561**、`@emdash/core` **2884 = 2884**、原生 **14 = 14**。
#   （`pnpm run package:linux` 之所以没这个病，是因为 `pnpm run` 会把 UA 设成 pnpm。）
#
# 用法: bash scripts/xg-package-linux.sh            # 打完**校验通过**才替换到 release/
#       XG_ALLOW_DIRTY=1 bash scripts/xg-package-linux.sh   # 明知有别人的 WIP 也要打（会编进包）
#       XG_ALLOW_AHEAD=1 bash scripts/xg-package-linux.sh   # 本地落后/分叉镜像时也打（只放宽 pre-check ①，② 脏树仍会拦）
# 退出码: 0 = 已打出并校验通过的包；非 0 = 没打成 / 校验没过（**不会**动 release/ 里在用的包）
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
APP=apps/emdash-desktop
APP_ABS="$(pwd)/$APP"
PKG="$APP_ABS/release-new/emdash-x86_64.AppImage"
EXPECT_TOP=${XG_EXPECT_TOP_MODULES:-500}          # asar 顶层 node_modules 下限（正常 561）

# [XG-CUSTOM 2026-10-11] 🔴 原生模块：**重编只是 best-effort，闸门是判据**
#   背景（当天实测）：上游 `npmRebuild:false` ⇒ 打包不自动重编；但**手工重编也常打偏**
#   （pnpm hoisted 下 electron-rebuild 扫的不是被打包的那份）。而**唯一能回答 ABI 对不对**的是
#   **用 Electron 自己的 node 去 require**：md5 只能回答"是不是同一个文件"。
#   ⇒ 本步：先按 Electron 目标装一次 prebuild（失败只警告，因为可能无网/无缓存），
#      **然后无条件跑判据；判据不过就 exit 1 拒绝出包**（绝不允许再打出必进恢复界面的包）。
echo "=== ⓪ 原生模块：Electron 目标重装（best-effort）+ ABI 判据（闸门）==="
ELEC_VER=$(node -p "require('./apps/emdash-desktop/package.json').devDependencies.electron" | tr -d '^~')
( cd node_modules/better-sqlite3 && ../../node_modules/.bin/prebuild-install \
    --runtime=electron --target="$ELEC_VER" --arch=x64 >/dev/null 2>&1 \
  && echo "   prebuild-install: OK（目标 electron $ELEC_VER）" \
  || echo "   prebuild-install: 跳过/失败（无网或无缓存）—— 交给下面的判据裁决" )
echo "   判据：Electron $ELEC_VER 能否 require 原生模块"
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron -e "
  const fs=require('fs'), path=require('path');
  const roots=[['better-sqlite3','node_modules/better-sqlite3']];
  let bad=0;
  for (const [name,dir] of roots) {
    try { require(path.resolve(dir)); console.log('   ✅ '+name+' 可加载（ABI 匹配）'); }
    catch(e){ bad++; console.log('   ❌ '+name+' 加载失败: '+String(e.message||e).split('\n')[0]); }
  }
  process.exit(bad?1:0)" || { echo "!! 原生模块 ABI 判据不过 ⇒ 拒绝打包（打出来必进恢复界面）"; exit 1; }

echo "=== ① 打包前检查（未提交改动会被编进包！脚本自己那句提示是错的，见文件头）==="
if [ "${XG_ALLOW_DIRTY:-}" = "1" ]; then
  bash scripts/xg-pre-package.sh --force || true
else
  bash scripts/xg-pre-package.sh || { echo "❌ 树不干净；确认要带 WIP 打就加 XG_ALLOW_DIRTY=1"; exit 1; }
fi


# [XG-CUSTOM 2026-11-27] 🔴 **dist 新鲜度闸门**：packages/*/dist 必须比 src 新。
#   事故：本脚本只跑 apps/emdash-desktop 的 build，**不跑根 `pnpm run build`** ⇒ packages/plugins/dist
#   停在旧版本（仍 import ClientSideConnection），而 SDK 已 2.12（导出已删）⇒ 包一启动就崩。
#   「源码对、产物旧」看源码永远查不出来，只能比时间。绕过：XG_SKIP_DIST_FRESH=1（会打印警告）。
echo "=== ①·补 dist 新鲜度闸门（packages/*/dist vs src）==="
if [ -f ../scripts/xg-dist-fresh-check.py ]; then
  python3 ../scripts/xg-dist-fresh-check.py --root . || { echo "❌ 拒绝打包：先跑根构建 pnpm run build（见 OPS 第一条·五）"; exit 1; }
elif [ -f "${ROOT:-}/scripts/xg-dist-fresh-check.py" ]; then
  python3 "$ROOT/scripts/xg-dist-fresh-check.py" --root "$ROOT/.." || { echo "❌ 拒绝打包：先跑根构建"; exit 1; }
else
  echo "  ⚠️ 找不到 xg-dist-fresh-check.py，跳过该闸门"
fi

echo "=== ② 编译（electron-vite build）==="
# [XG-CUSTOM] 2026-10-06 —— **先清 `out/` 再编译**（实测踩到）：`pnpm run build` 不会删掉上一轮
#   带内容哈希的旧 chunk，它们会被原样打进 app.asar ⇒ 包里同时存在**多份旧代码**。
#   实测（1.2.20-xiangwo 那次，两种打法的原始数字）：
#     · 不清：asar **893,218,107 B**（条目 42961）、AppImage **327,517,176 B**，
#             asar 里能搜到 **21 处**旧串 `socks5://100.125.4.119:1080`（新缺省只有 1 处）；
#     · 清了：asar **413,188,434 B**（条目 42162）、AppImage **231,559,337 B**，
#             旧串 **0 处**、新串 1 处（顶层包 561 / @emdash/core 2891 / 原生 14 三个判据不变）。
#   ⚠️ 那些旧 chunk **不在入口的 import 图里**（各自只被自己引用）⇒ 不影响功能，
#   但让包体积虚高 ~96MB，还会把「包里到底是哪版代码」的审计变成猜谜 —— 所以必须清。
rm -rf "$APP/out"
(cd "$APP" && pnpm run build) || { echo "❌ 编译失败"; exit 1; }

echo "=== ③ 打包（显式带 pnpm UA —— 文件头那个坑就靠这一行）==="
UA="pnpm/10.28.2 npm/? node/$(node -v) $(uname -s | tr '[:upper:]' '[:lower:]') $(uname -m)"
# [XG-CUSTOM 2026-10-11] 🔴 必须显式给 `npm_package_version`：本脚本是**直接调** electron-builder
#   （不走 `pnpm run`）⇒ npm 不会注入它。而 `electron-builder.config.ts` 里取产物前缀
#   （`ARTIFACT_PREFIX` 来自 `app-identity.ts` 的 JSON import）在 **jiti** 加载器下是 `undefined`
#   ⇒ 产物名会变成 `undefined-x86_64.AppImage`（真机踩过两次）。这里把版本显式喂进去。
VER_APP="$(node -p "require('$APP_ABS/package.json').version")"
echo "  版本 = $VER_APP"
  # [XG-CUSTOM 2026-11-17] **离线支路**：`XG_ELECTRON_DIST` 指向本机已装好的 Electron 运行时
  #   （如 `node_modules/electron/dist`，版本须与 electron 依赖一致）⇒ electron-builder 不再去下载
  #   `electron-v<ver>-linux-x64.zip`。不设该变量 ⇒ 行为与原来完全一致（走缓存/下载）。
(cd "$APP" && rm -rf release-new && npm_config_user_agent="$UA" npm_package_version="$VER_APP" \
  ../../node_modules/.bin/electron-builder --linux AppImage --publish never \
  --config electron-builder.config.ts -c.directories.output=release-new \
    ${XG_ELECTRON_DIST:+-c.electronDist="$XG_ELECTRON_DIST"} ) || { echo "❌ 打包失败"; exit 1; }
# [XG-CUSTOM 2026-10-11] 🔴 产物名**带版本**（`electron-builder.config.ts` 的 artifactName =
#   `${ARTIFACT_PREFIX}-${arch}.${ext}`），而下面的 ④ ⑤ 步都按**固定路径** `emdash-x86_64.AppImage`
#   去找 ⇒ 之前会在这一行假失败（真机：`❌ 没找到产物 …/release-new/emdash-x86_64.AppImage`，
#   而包里躺着的其实是 `emdash-1.2.39-xiangwo-x86_64.AppImage`）。
#   这里**先摆回固定路径**再做后面所有校验；带版本的那份在第 ⑥ 步另存，不丢。
if [ ! -f "$PKG" ]; then
  _found=$(ls -1 "$APP_ABS"/release-new/*.AppImage 2>/dev/null | head -1)
  if [ -n "${_found:-}" ]; then
    cp -a "$_found" "$PKG"
    echo "  产物名带版本：$(basename "$_found") ⇒ 另存为固定路径 $(basename "$PKG")"
  fi
fi
[ -f "$PKG" ] || { echo "❌ 没找到产物 $PKG"; exit 1; }

echo "=== ④ 校验 asar：防「静默缺包」（顶层包数 / workspace 包 / 原生模块）==="
TMP=$(mktemp -d /tmp/xg-pkg-check-XXXXXX)
(cd "$TMP" && "$PKG" --appimage-extract 'resources/app.asar' >/dev/null 2>&1)
ASAR="$TMP/squashfs-root/resources/app.asar"
[ -f "$ASAR" ] || { echo "❌ 解不出 app.asar"; rm -rf "$TMP"; exit 1; }
STATS=$(node - "$ASAR" <<'EOF'
const a = require('@electron/asar');
const l = a.listPackage(process.argv[2]);
const top = new Set(
  l
    .map((x) => {
      const m = x.match(/^\/node_modules\/((?:@[^/]+\/)?[^/]+)(\/|$)/);
      return m ? m[1] : null;
    })
    .filter(Boolean)
);
const core = l.filter((x) => /\/node_modules\/@emdash\/core\//.test(x)).length;
const native = l.filter((x) => /\.node$/.test(x)).length;
console.log(JSON.stringify({ top: top.size, core, native, total: l.length }));
EOF
)
rm -rf "$TMP"
echo "   $STATS"
TOP=$(printf '%s' "$STATS" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).top))')
CORE=$(printf '%s' "$STATS" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).core))')
if [ "${TOP:-0}" -lt "$EXPECT_TOP" ] || [ "${CORE:-0}" -eq 0 ]; then
  echo "❌ 校验不过：顶层包 $TOP（应 ≥$EXPECT_TOP）/ @emdash/core 条目 $CORE（应 >0）"
  echo "   ⇒ 这就是「按 npm 收集」的缺包形态（见文件头）。**没有替换 release/ 里在用的包。**"
  echo "   排查：确认用了本脚本（UA 带 pnpm）、或给 $APP/package.json 加 \"packageManager\" 字段。"
  exit 1
fi
echo "   ✅ 顶层包 $TOP ≥ $EXPECT_TOP，且 @emdash/core 在包里"

# [XG-CUSTOM 2026-10-11] 产物名现在带版本（electron-builder 的 artifactName）
#   ⇒ 这里先把它摆回**固定路径**（桌面/菜单/wrapper 都指着 release/emdash-x86_64.AppImage），
#      再另存一份**带版本**的归档件（交付/回滚用）——  XG-VERSIONED
VER=$(node -p "require('./apps/emdash-desktop/package.json').version")
for f in apps/emdash-desktop/release-new/*.AppImage; do
  [ -e "$f" ] || continue
  case "$f" in *emdash-x86_64.AppImage) NEW="$f";; *"$VER"*) NEW="$f";; esac
done
if [ -n "${NEW:-}" ] && [ "$(basename "$NEW")" != "emdash-x86_64.AppImage" ]; then
  cp -a "$NEW" "apps/emdash-desktop/release-new/emdash-$VER-x86_64.AppImage"
  mv -f "$NEW" apps/emdash-desktop/release-new/emdash-x86_64.AppImage
  echo "  产物已摆回固定路径 + 另存 emdash-$VER-x86_64.AppImage"
fi

echo "=== ⑤ 原子替换（先备份在用的那份，名字带 .bak- 不会被 pre-check 当脏）==="
# ⚠️ 必须用 `mv`（rename）而不是就地覆盖：正在跑的实例把 AppImage 以 FUSE 只读挂载着，
#    覆盖同一 inode 会让它的后续读失败（可能崩）；rename 只换目录项，**跑着的旧实例照旧活着**，
#    等 `systemctl --user restart emdash` 或下次登录才切到新包（2026-10-05 实测：12:17 替换时
#    11:38 起的那个实例继续正常工作）。
REL="$APP_ABS/release"
KEEP_BAK=${XG_KEEP_BAK:-3}                # 只留最近 N 份备份（每份 ~320MB，别把盘堆满）
if [ -f "$REL/emdash-x86_64.AppImage" ]; then
  BAK="$REL/emdash-x86_64.AppImage.bak-$(date +%Y%m%d-%H%M)"
  cp -p "$REL/emdash-x86_64.AppImage" "$BAK" && echo "   旧包备份 → $BAK"
fi
mv -f "$PKG" "$REL/emdash-x86_64.AppImage" || { echo "❌ 替换失败"; exit 1; }
# [XG-CUSTOM 2026-11-29] 闸门回写：pre-check 读 .last-shipped-version 判「版本必须 +1」，
#   但此前全仓只有「读」没有「写」——文件自 2026-11-15 起一直是 1.2.83，闸从 1.2.84
#   到 1.2.181 一路放行（同号两产物就是这么来的）。这里在替换成功之后写回；
#   替换失败已在上一行 exit，不会写脏。XG_ALLOW_SAME_VERSION=1 的例外保留。
if printf '%s\n' "$VER" > "$REL/.last-shipped-version"; then
  echo "   版本闸上弦 → .last-shipped-version = $VER"
else
  echo "   ⚠️ 版本闸回写失败（$REL/.last-shipped-version）—— 下次同号重打仍会被放行"
fi
rm -rf "$APP_ABS/release-new"          # 收走解包目录（~1GB），别堆在仓库里
# 备份只留最近 KEEP_BAK 份（按 mtime；`ls -t` 不认 `--time-style`，这里只用路径）
ls -t "$REL"/emdash-x86_64.AppImage.bak-* 2>/dev/null | tail -n "+$((KEEP_BAK + 1))" | while read -r old; do
  rm -f "$old" && echo "   清理旧备份（只留最近 $KEEP_BAK 份）→ $(basename "$old")"
done
# 清掉「被 kill -9 / 异常退出」留下的 FUSE 挂载点（活着的实例别动）
for m in $(mount | awk '/mount_emdash/ {print $3}'); do
  pid=$(ls -l /proc/*/exe 2>/dev/null | grep -c "$m" || true)
  if [ "${pid:-0}" -eq 0 ]; then
    (fusermount3 -u "$m" 2>/dev/null || fusermount -u "$m" 2>/dev/null) && echo "   清掉残留挂载 $m"
  fi
done
ls -l --time-style=+%m-%d\ %H:%M "$REL/emdash-x86_64.AppImage"
md5sum "$REL/emdash-x86_64.AppImage"
# [XG-CUSTOM 2026-10-11] 原来这里写「让新包生效：systemctl --user restart emdash」——**那是错的**：
#   实测（2026-10-11）restart 会把服务推进 auto-restart 循环、应用起不来、还会因连续失败进恢复界面。
#   正确：**让用户点桌面图标**（见 emdash-运行经验-OPS.md「启动/重启 emdash（Deepin 25）」）。
echo "=== ✅ 完成。让新包生效：**请用户点桌面图标**（AI 不要 restart/kill —— 见 OPS「启动/重启 emdash（Deepin 25）」）==="
