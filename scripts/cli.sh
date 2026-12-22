#!/bin/sh
# LocalMCP CLI One-Command Bootstrap (macOS / Linux, POSIX sh)
# Usage: curl -fsSL https://localmcp.net/cli.sh | sh
# CN fallback: curl -fsSL https://dl-cn.localmcp.quietphoenix.top/scripts/cli.sh | sh
# GitHub fallback: curl -fsSL https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/cli.sh | sh
set -eu

CLI_DEFAULT_NODE_VERSION="24.24.0"
CLI_DEFAULT_MIN_MAJOR=24
CLI_DEFAULT_PACKAGE="localmcp-cli"
CLI_DEFAULT_NPM_FALLBACK_REGISTRY="https://registry.npmmirror.com"

NODE_VERSION="${LOCALMCP_NODE_VERSION:-$CLI_DEFAULT_NODE_VERSION}"
NODE_VERSION="$(printf '%s' "$NODE_VERSION" | sed 's/^[vV]//')"
MIN_MAJOR="${LOCALMCP_NODE_MIN_MAJOR:-$CLI_DEFAULT_MIN_MAJOR}"
CLI_PACKAGE="${LOCALMCP_CLI_PACKAGE:-$CLI_DEFAULT_PACKAGE}"
NODE_BASE_DIR="${LOCALMCP_NODE_DIR:-${HOME}/.local-mcp/node}"

log_step() {
  printf '[LocalMCP] %s\n' "$1"
}

log_warn() {
  printf '[LocalMCP] 警告: %s\n' "$1" >&2
}

print_fallback_help() {
  printf '\n' >&2
  printf '[LocalMCP] 手动兜底方案:\n' >&2
  printf '  1. 手动安装 Node.js >= %s:\n' "$MIN_MAJOR" >&2
  printf '     - 官方下载: https://nodejs.org/zh-cn/download\n' >&2
  printf '     - 国内镜像: https://npmmirror.com/mirrors/node/v%s/\n' "$NODE_VERSION" >&2
  printf '  2. 直接安装 LocalMCP 桌面端 (内置 Node, 无需单独安装 Node):\n' >&2
  printf '     - 官网下载: https://localmcp.net/zh/\n' >&2
  printf '     - GitHub Releases: https://github.com/ssesweb/local-mcp/releases/latest\n' >&2
  printf '     - macOS 桌面端脚本 (国内加速): curl -fsSL https://dl-cn.localmcp.quietphoenix.top/scripts/install.sh | bash\n' >&2
  printf '  3. CLI 启动脚本备用地址:\n' >&2
  printf '     - 国内加速: curl -fsSL https://dl-cn.localmcp.quietphoenix.top/scripts/cli.sh | sh\n' >&2
  printf '     - GitHub Raw: curl -fsSL https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/cli.sh | sh\n' >&2
  printf '\n' >&2
}

fail_with_help() {
  printf '\n[LocalMCP] 执行失败: %s\n' "$1" >&2
  print_fallback_help
  exit 1
}

get_pinned_node_sha256() {
  case "$1" in
    node-v24.24.0-darwin-arm64.tar.gz) printf '%s\n' "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14" ;;
    node-v24.24.0-darwin-x64.tar.gz)   printf '%s\n' "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272" ;;
    node-v24.24.0-linux-arm64.tar.gz)  printf '%s\n' "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8" ;;
    node-v24.24.0-linux-x64.tar.gz)    printf '%s\n' "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937" ;;
    node-v24.24.0-linux-x64-musl.tar.gz) printf '%s\n' "d1925d6e631a2182b4982b0fd694e4e8a5aedee3dae26c82d5f47b13acc616b6" ;;
    *) printf '%s\n' "" ;;
  esac
}

detect_target_platform() {
  _raw_os="${LOCALMCP_TARGET_OS:-$(uname -s)}"
  _raw_arch="${LOCALMCP_TARGET_ARCH:-$(uname -m)}"
  case "$_raw_os" in
    Darwin|darwin) TARGET_OS="darwin" ;;
    Linux|linux)   TARGET_OS="linux" ;;
    *)
      fail_with_help "不支持的操作系统: ${_raw_os} (macOS/Linux 请用此脚本; Windows 请在 PowerShell 运行 irm https://localmcp.net/cli.ps1 | iex)"
      ;;
  esac
  case "$_raw_arch" in
    x86_64|amd64|x64)   TARGET_ARCH="x64" ;;
    arm64|aarch64)      TARGET_ARCH="arm64" ;;
    *)
      fail_with_help "不支持的 CPU 架构: ${_raw_arch} (目前仅支持 x64 和 arm64)"
      ;;
  esac
  TARGET_SUFFIX=""
  if [ "$TARGET_OS" = "linux" ] && [ "$TARGET_ARCH" = "x64" ]; then
    if [ "${LOCALMCP_TARGET_LIBC:-}" = "musl" ]; then
      TARGET_SUFFIX="-musl"
    elif [ -z "${LOCALMCP_TARGET_LIBC:-}" ]; then
      if ls /lib/ld-musl-*.so.1 >/dev/null 2>&1; then
        TARGET_SUFFIX="-musl"
      elif command -v ldd >/dev/null 2>&1; then
        if ldd --version 2>&1 | grep -qi musl; then
          TARGET_SUFFIX="-musl"
        fi
      fi
    fi
  fi
  TARGET_PLATFORM="${TARGET_OS}-${TARGET_ARCH}${TARGET_SUFFIX}"
}

parse_node_major() {
  printf '%s' "$1" | sed 's/^[vV]//' | sed -nE 's/^([0-9]+).*/\1/p' | head -n 1
}

resolve_sibling_npx() {
  _node_bin="$1"
  _node_dir="$(dirname "$_node_bin")"
  if [ -x "${_node_dir}/npx" ]; then
    printf '%s\n' "${_node_dir}/npx"
    return 0
  fi
  if [ -f "${_node_dir}/npx.cmd" ]; then
    printf '%s\n' "${_node_dir}/npx.cmd"
    return 0
  fi
  if command -v npx >/dev/null 2>&1; then
    command -v npx
    return 0
  fi
  printf '%s\n' ""
}

probe_node_bin() {
  _cand="$1"
  PROBE_FOUND=0
  PROBE_OK=0
  PROBE_VER=""
  PROBE_MAJOR=0
  PROBE_NPX=""
  if [ -z "$_cand" ] || [ ! -x "$_cand" ]; then
    return 0
  fi
  _raw_ver="$("$_cand" -v 2>/dev/null | tr -d '\r' | sed -n '1p' || true)"
  if [ -z "$_raw_ver" ]; then
    return 0
  fi
  _clean_ver="$(printf '%s' "$_raw_ver" | sed 's/^[vV]//')"
  _major="$(parse_node_major "$_clean_ver")"
  if [ -z "$_major" ]; then
    return 0
  fi
  PROBE_FOUND=1
  PROBE_VER="$_clean_ver"
  PROBE_MAJOR="$_major"
  PROBE_NPX="$(resolve_sibling_npx "$_cand")"
  if [ "$_major" -ge "$MIN_MAJOR" ] && [ -n "$PROBE_NPX" ]; then
    PROBE_OK=1
  fi
}

find_existing_node() {
  FOUND_ANY=0
  FOUND_OK=0
  FOUND_PATH=""
  FOUND_VER=""
  FOUND_MAJOR=0
  FOUND_NPX=""

  _path_node="$(command -v node 2>/dev/null || true)"
  _portable_node="${NODE_BASE_DIR}/current/bin/node"

  for _cand in "$_path_node" "$_portable_node"; do
    [ -n "$_cand" ] || continue
    probe_node_bin "$_cand"
    if [ "$PROBE_OK" -eq 1 ]; then
      FOUND_ANY=1
      FOUND_OK=1
      FOUND_PATH="$_cand"
      FOUND_VER="$PROBE_VER"
      FOUND_MAJOR="$PROBE_MAJOR"
      FOUND_NPX="$PROBE_NPX"
      return 0
    fi
    if [ "$PROBE_FOUND" -eq 1 ]; then
      if [ "$FOUND_ANY" -eq 0 ] || [ "$PROBE_MAJOR" -gt "$FOUND_MAJOR" ]; then
        FOUND_ANY=1
        FOUND_PATH="$_cand"
        FOUND_VER="$PROBE_VER"
        FOUND_MAJOR="$PROBE_MAJOR"
        FOUND_NPX="$PROBE_NPX"
      fi
    fi
  done
}

download_file() {
  _url="$1"
  _dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fSL --retry 3 --retry-delay 2 --connect-timeout 15 -o "$_dest" "$_url"
    return $?
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -q --tries=3 --timeout=30 -O "$_dest" "$_url"
    return $?
  fi
  log_warn "未检测到 curl 或 wget, 无法下载 ${_url}"
  return 127
}

probe_url_ok() {
  _probe_url="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSI --connect-timeout 2 --max-time 3 "$_probe_url" >/dev/null 2>&1
    return $?
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -q --spider --timeout=3 "$_probe_url" >/dev/null 2>&1
    return $?
  fi
  return 1
}

compute_sha256() {
  _file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$_file" | awk '{ print tolower($1) }'
    return 0
  fi
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$_file" | awk '{ print tolower($1) }'
    return 0
  fi
  if command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$_file" | awk '{ print tolower($NF) }'
    return 0
  fi
  fail_with_help "未检测到 sha256sum / shasum / openssl, 无法校验下载文件安全性"
}

build_mirror_list() {
  if [ -n "${LOCALMCP_NODE_MIRROR:-}" ]; then
    MIRROR_LIST="$(printf '%s' "$LOCALMCP_NODE_MIRROR" | tr ',' ' ')"
    return 0
  fi
  _cn="https://npmmirror.com/mirrors/node/v${NODE_VERSION}"
  _official="https://nodejs.org/dist/v${NODE_VERSION}"
  if probe_url_ok "${_cn}/SHASUMS256.txt"; then
    MIRROR_LIST="${_cn} ${_official}"
  else
    MIRROR_LIST="${_official} ${_cn}"
  fi
}

get_expected_sha256() {
  _artifact="$1"
  _tmp_dir="$2"
  _pinned="$(get_pinned_node_sha256 "$_artifact")"
  if [ -n "$_pinned" ]; then
    printf '%s\n' "$_pinned"
    return 0
  fi
  for _base in $MIRROR_LIST; do
    _clean_base="$(printf '%s' "$_base" | sed 's#/*$##')"
    _sums_file="${_tmp_dir}/SHASUMS256.txt"
    rm -f "$_sums_file"
    if download_file "${_clean_base}/SHASUMS256.txt" "$_sums_file" 2>/dev/null; then
      _h="$(awk -v target="$_artifact" '$2 == target || $2 == ("*" target) { print tolower($1); exit }' "$_sums_file" || true)"
      if [ -n "$_h" ]; then
        printf '%s\n' "$_h"
        return 0
      fi
    fi
  done
  printf '%s\n' ""
}

install_portable_node() {
  detect_target_platform
  _artifact="node-v${NODE_VERSION}-${TARGET_PLATFORM}.tar.gz"
  if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
    fail_with_help "未检测到 curl 或 wget, 无法自动下载 Node.js"
  fi
  if ! command -v tar >/dev/null 2>&1; then
    fail_with_help "未检测到 tar 命令, 无法解压 ${_artifact}"
  fi
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1 && ! command -v openssl >/dev/null 2>&1; then
    fail_with_help "未检测到 sha256sum / shasum / openssl, 无法校验下载文件安全性"
  fi
  _current_dir="${NODE_BASE_DIR}/current"
  mkdir -p "$NODE_BASE_DIR"

  _tmp_dir="$(mktemp -d "${NODE_BASE_DIR}/.tmp.XXXXXX")"
  _stage_dir="${NODE_BASE_DIR}/.stage.$$"
  _bak_dir="${NODE_BASE_DIR}/.bak.$$"
  cleanup_tmp() {
    rm -rf "$_tmp_dir" "$_stage_dir" "$_bak_dir"
  }
  trap cleanup_tmp EXIT INT TERM

  log_step "[2/4] 正在探测最快的官方 Node.js v${NODE_VERSION} (${TARGET_PLATFORM}) 下载源..."
  build_mirror_list

  _expected_hash="$(get_expected_sha256 "$_artifact" "$_tmp_dir")"
  if [ -z "$_expected_hash" ]; then
    fail_with_help "无法获取 ${_artifact} 的官方 SHA-256 校验值, 为确保安全已中止安装"
  fi

  _archive_path="${_tmp_dir}/${_artifact}"
  _downloaded=0
  _last_err=""
  for _base in $MIRROR_LIST; do
    _clean_base="$(printf '%s' "$_base" | sed 's#/*$##')"
    _url="${_clean_base}/${_artifact}"
    log_step "[2/4] 正在下载便携版 Node.js: ${_url}"
    rm -f "$_archive_path"
    if ! download_file "$_url" "$_archive_path"; then
      _last_err="下载失败: ${_url}"
      log_warn "${_last_err}, 尝试备用源..."
      continue
    fi
    _actual_hash="$(compute_sha256 "$_archive_path")"
    if [ "$_actual_hash" != "$_expected_hash" ]; then
      _last_err="SHA-256 校验不通过 (期望 ${_expected_hash}, 实际 ${_actual_hash})"
      log_warn "${_last_err}, 清理文件并尝试备用源..."
      rm -f "$_archive_path"
      continue
    fi
    _short_hash="$(printf '%s' "$_actual_hash" | cut -c1-12)"
    log_step "[3/4] SHA-256 校验通过 (${_short_hash}...)"
    _downloaded=1
    break
  done

  if [ "$_downloaded" -ne 1 ]; then
    fail_with_help "所有下载源均失败 (${_last_err})"
  fi

  if ! command -v tar >/dev/null 2>&1; then
    fail_with_help "未检测到 tar 命令, 无法解压 ${_artifact}"
  fi

  if tar -tzf "$_archive_path" | grep -Eq '(^|/)\.\.(/|$)|^/'; then
    fail_with_help "压缩包中检测到不安全路径, 已拒绝解压"
  fi

  log_step "[3/4] 正在解压到用户目录 (${_current_dir}, 无需 sudo, 不修改系统 PATH 或 shell 配置)..."
  _extract_root="${_tmp_dir}/extract"
  mkdir -p "$_extract_root"
  tar -xzf "$_archive_path" -C "$_extract_root"

  _extracted_node="$(find "$_extract_root" -maxdepth 4 -type f -path '*/bin/node' | head -n 1 || true)"
  if [ -z "$_extracted_node" ]; then
    fail_with_help "解压完成但未找到 bin/node, 压缩包内容异常"
  fi
  _pkg_root="$(dirname "$(dirname "$_extracted_node")")"

  rm -rf "$_stage_dir" "$_bak_dir"
  mv "$_pkg_root" "$_stage_dir"

  probe_node_bin "${_stage_dir}/bin/node"
  if [ "$PROBE_OK" -ne 1 ]; then
    fail_with_help "解压后的 Node.js 未满足要求 (版本: ${PROBE_VER:-unknown}, npx: ${PROBE_NPX:-missing})"
  fi

  if [ -e "$_current_dir" ]; then
    mv "$_current_dir" "$_bak_dir"
  fi
  if mv "$_stage_dir" "$_current_dir"; then
    rm -rf "$_bak_dir"
  else
    if [ -e "$_bak_dir" ] && [ ! -e "$_current_dir" ]; then
      mv "$_bak_dir" "$_current_dir"
    fi
    fail_with_help "切换便携版 Node.js 目录失败: ${_current_dir}"
  fi

  rm -rf "$_tmp_dir"
  trap - EXIT INT TERM

  FOUND_PATH="${_current_dir}/bin/node"
  probe_node_bin "$FOUND_PATH"
  if [ "$PROBE_OK" -ne 1 ]; then
    fail_with_help "便携版 Node.js 落盘后验证失败"
  fi
  FOUND_VER="$PROBE_VER"
  FOUND_NPX="$PROBE_NPX"
  log_step "[3/4] 便携版 Node.js v${FOUND_VER} 安装完成: ${FOUND_PATH}"
}

launch_cli() {
  _node_bin_dir="$(dirname "$FOUND_PATH")"
  PATH="${_node_bin_dir}:${PATH}"
  export PATH

  _npx_bin="$FOUND_NPX"
  if [ -z "$_npx_bin" ]; then
    _npx_bin="$(resolve_sibling_npx "$FOUND_PATH")"
  fi
  if [ -z "$_npx_bin" ]; then
    fail_with_help "未找到 npx 可执行文件, 无法启动 ${CLI_PACKAGE}"
  fi

  _explicit_registry="${LOCALMCP_NPM_REGISTRY:-}"
  log_step "[4/4] 正在启动 ${CLI_PACKAGE} (Node.js v${FOUND_VER})..."

  set +e
  _use_tty=0
  if [ ! -t 0 ] && [ "$#" -eq 0 ] && [ -r /dev/tty ] && ( : < /dev/tty ) 2>/dev/null; then
    _use_tty=1
  fi
  if [ -n "$_explicit_registry" ]; then
    if [ "$_use_tty" -eq 1 ]; then
      "$_npx_bin" -y "--registry=${_explicit_registry}" "$CLI_PACKAGE" < /dev/tty
    else
      "$_npx_bin" -y "--registry=${_explicit_registry}" "$CLI_PACKAGE" "$@"
    fi
    _code=$?
  else
    if [ "$_use_tty" -eq 1 ]; then
      "$_npx_bin" -y "$CLI_PACKAGE" < /dev/tty
    else
      "$_npx_bin" -y "$CLI_PACKAGE" "$@"
    fi
    _code=$?
  fi
  set -e

  if [ "$_code" -eq 0 ]; then
    return 0
  fi

  if [ -z "$_explicit_registry" ]; then
    log_warn "首次通过默认 npm 源启动失败 (退出码 ${_code}), 正在切换国内镜像重试 (${CLI_DEFAULT_NPM_FALLBACK_REGISTRY})..."
    set +e
    if [ "$_use_tty" -eq 1 ]; then
      "$_npx_bin" -y "--registry=${CLI_DEFAULT_NPM_FALLBACK_REGISTRY}" "$CLI_PACKAGE" < /dev/tty
    else
      "$_npx_bin" -y "--registry=${CLI_DEFAULT_NPM_FALLBACK_REGISTRY}" "$CLI_PACKAGE" "$@"
    fi
    _retry_code=$?
    set -e
    if [ "$_retry_code" -eq 0 ]; then
      return 0
    fi
    fail_with_help "启动 ${CLI_PACKAGE} 失败 (默认源退出码 ${_code}, 国内镜像退出码 ${_retry_code})"
  fi

  fail_with_help "启动 ${CLI_PACKAGE} 失败 (退出码 ${_code})"
}

main() {
  log_step "[1/4] 正在检测本机 Node.js 环境 (要求 >= v${MIN_MAJOR})..."
  find_existing_node
  ACTION="existing"

  if [ "$FOUND_OK" -eq 1 ]; then
    log_step "[1/4] 检测到可用 Node.js v${FOUND_VER} (${FOUND_PATH}), 直接启动..."
  else
    if [ "$FOUND_ANY" -eq 1 ]; then
      log_step "[1/4] 检测到 Node.js v${FOUND_VER} (${FOUND_PATH}), 版本低于 v${MIN_MAJOR}, 准备自动下载便携版 Node.js v${NODE_VERSION} 到用户目录..."
      ACTION="upgraded"
    else
      log_step "[1/4] 未检测到 Node.js, 准备自动下载便携版 Node.js v${NODE_VERSION} 到用户目录..."
      ACTION="installed"
    fi
    install_portable_node
  fi

  if [ "${LOCALMCP_SKIP_START:-0}" = "1" ]; then
    log_step "NODE_READY=${FOUND_PATH} VERSION=${FOUND_VER} ACTION=${ACTION} NPX=${FOUND_NPX}"
    return 0
  fi

  launch_cli "$@"
}

main "$@"
