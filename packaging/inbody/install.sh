#!/usr/bin/env bash
# InBody AI Desktop one-line installer for macOS (zero Node.js dependency).
# Usage:
#   curl -fsSL https://api.weareinbodyai.com/downloads/ai-desktop/install.sh | bash
set -euo pipefail

BASE_URL="${INBODY_AI_DOWNLOAD_URL:-https://api.weareinbodyai.com/downloads/ai-desktop}"
TENANT_ID="547afe76-db4a-45d9-9af8-c970051a4c7d"
CLIENT_ID="e530089f-b183-4f7c-adc8-f130e619920e"
SCOPE="api://460fda2b-e82c-453b-af09-b2257ff9cd4e/Installer.Download"
AUTHORITY="https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0"
APP_BUNDLE="InBody AI.app"
PORTAL_URL="https://developer.weareinbodyai.com"

INSTALL_DIR=""
LAUNCH=1
SKIP_KEY=0

while [ $# -gt 0 ]; do
  case "$1" in
    --base-url) BASE_URL="$2"; shift 2 ;;
    --install-dir) INSTALL_DIR="$2"; shift 2 ;;
    --no-launch) LAUNCH=0; shift ;;
    --skip-key) SKIP_KEY=1; shift ;;
    -h|--help)
      cat <<'EOF'
InBody AI Desktop macOS 설치 스크립트
사용법:
  curl -fsSL https://api.weareinbodyai.com/downloads/ai-desktop/install.sh | bash
옵션:
  --base-url <url>      다운로드 기본 URL 재지정
  --install-dir <dir>   설치 경로 지정 (기본: /Applications 또는 ~/Applications)
  --no-launch           설치 후 자동 실행 안 함
  --skip-key            APIM 키 상태 안내 생략
EOF
      exit 0
      ;;
    *) echo "알 수 없는 옵션: $1" >&2; exit 2 ;;
  esac
done

fail() {
  printf '\n[오류] %s\n' "$1" >&2
  exit 1
}

[ "$(uname -s)" = "Darwin" ] || fail "이 스크립트는 macOS 전용입니다. Windows는 install.ps1을 사용하세요."

case "$(uname -m)" in
  arm64|aarch64) TARGET="darwin-arm64" ;;
  x86_64) TARGET="darwin-x64" ;;
  *) fail "지원하지 않는 CPU 아키텍처입니다: $(uname -m)" ;;
esac

case "$BASE_URL" in
  https://*|http://127.0.0.1*|http://localhost*) ;;
  *) fail "보안상 HTTPS URL만 허용됩니다: $BASE_URL" ;;
esac

BASE_URL="${BASE_URL%/}"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/inbody-ai-install.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

acquire_entra_token() {
  if [ -n "${INBODY_INSTALLER_TOKEN:-}" ]; then
    printf '%s' "$INBODY_INSTALLER_TOKEN"
    return 0
  fi
  printf '브라우저에서 InBody 회사 계정(Microsoft 365)으로 로그인하세요...\n' >&2
  /usr/bin/perl - "$AUTHORITY" "$CLIENT_ID" "$SCOPE" <<'INBODY_MACOS_OAUTH'
use strict;
use warnings;
use IO::Socket::INET;
use IO::Select;
use Digest::SHA qw(sha256);
use MIME::Base64 qw(encode_base64);
use JSON::PP qw(decode_json);

my ($authority, $client_id, $scope) = @ARGV;
my $callback_path = '/inbody-installer/callback';

sub b64url {
  my ($raw) = @_;
  my $s = encode_base64($raw, '');
  $s =~ tr{+/}{-_};
  $s =~ s/=+$//;
  return $s;
}
sub rand_bytes {
  open my $fh, '<:raw', '/dev/urandom' or die "urandom failed\n";
  my $buf = '';
  read($fh, $buf, $_[0]) == $_[0] or die "short urandom read\n";
  close $fh;
  return $buf;
}
sub uri_enc {
  my ($s) = @_;
  $s =~ s/([^A-Za-z0-9\-._~])/sprintf('%%%02X', ord($1))/ge;
  return $s;
}
sub form_enc {
  my %kv = @_;
  return join('&', map { uri_enc($_) . '=' . uri_enc($kv{$_}) } sort keys %kv);
}

my $verifier = b64url(rand_bytes(32));
my $challenge = b64url(sha256($verifier));
my $state = b64url(rand_bytes(24));

my $listener = IO::Socket::INET->new(
  LocalAddr => '127.0.0.1',
  LocalPort => 0,
  Proto     => 'tcp',
  Listen    => 8,
) or die "로컬 로그인 콜백 리스너를 시작하지 못했습니다.\n";
$listener->blocking(0);

my $redirect = 'http://localhost:' . $listener->sockport . $callback_path;
my $auth_url = "$authority/authorize?" . form_enc(
  client_id             => $client_id,
  response_type         => 'code',
  response_mode         => 'query',
  redirect_uri          => $redirect,
  scope                 => $scope,
  state                 => $state,
  code_challenge_method => 'S256',
  code_challenge        => $challenge,
);

system('/usr/bin/open', $auth_url);

my $sel = IO::Select->new($listener);
my $deadline = time() + 300;
my $auth_code;
while (time() < $deadline && !defined $auth_code) {
  my @ready = $sel->can_read(1);
  next unless @ready;
  my $conn = $listener->accept() or next;
  my $req = '';
  my $csel = IO::Select->new($conn);
  while ($csel->can_read(2)) {
    my $chunk = '';
    my $n = sysread($conn, $chunk, 4096);
    last unless defined $n && $n > 0;
    $req .= $chunk;
    last if $req =~ /\r\n\r\n/ || length($req) > 16384;
  }
  my ($first) = split /\r?\n/, $req;
  my ($method, $target) = ($first // '') =~ m{\A(GET)\s+(\S+)\s+HTTP/1\.[01]\z};
  if (!$target) { close $conn; next; }
  my ($path, $qs) = split /\?/, $target, 2;
  if ($path ne $callback_path) {
    print $conn "HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\nNot found";
    close $conn;
    next;
  }
  my %params;
  for my $pair (split /&/, ($qs // '')) {
    my ($k, $v) = split /=/, $pair, 2;
    next unless defined $k;
    for ($k, $v) {
      $_ //= '';
      tr/+/ /;
      s/%([0-9A-Fa-f]{2})/chr(hex($1))/ge;
    }
    $params{$k} = $v;
  }
  if ($params{error}) {
    my $html = "<!doctype html><meta charset=utf-8><h3>로그인 취소됨</h3>";
    print $conn "HTTP/1.1 400 Bad Request\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n$html";
    close $conn;
    die "사내 로그인 실패: $params{error}\n";
  }
  if (($params{state} // '') eq $state && ($params{code} // '') ne '') {
    $auth_code = $params{code};
    my $html = "<!doctype html><meta charset=utf-8><body style='font-family:sans-serif;background:#1e0710;color:#fff;display:grid;place-items:center;height:100vh'><div><h2>InBody 사내 로그인 완료</h2><p>이 창을 닫고 터미널로 돌아가세요.</p></div></body>";
    print $conn "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n$html";
    close $conn;
    last;
  }
  print $conn "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nInvalid callback";
  close $conn;
}
close $listener;
die "사내 로그인 시간이 초과되었습니다.\n" unless defined $auth_code;

my $form = form_enc(
  client_id     => $client_id,
  grant_type    => 'authorization_code',
  code          => $auth_code,
  redirect_uri  => $redirect,
  code_verifier => $verifier,
  scope         => $scope,
);
open my $pipe, '-|', '/usr/bin/curl', '-sS', '--proto', '=https', '--tlsv1.2',
  '--max-time', '20', '--data-raw', $form, "$authority/token"
  or die "토큰 요청 실패\n";
local $/;
my $resp = <$pipe>;
close $pipe;
my $json = eval { decode_json($resp // '') };
die "토큰 응답 파싱 실패\n" unless ref($json) eq 'HASH' && !$json->{error};
my $tok = $json->{access_token} // '';
die "유효하지 않은 액세스 토큰\n" unless $tok =~ /\A[A-Za-z0-9._~+\/-]+=*\z/;
print $tok;
INBODY_MACOS_OAUTH
}

printf '\nInBody AI Desktop 설치를 시작합니다 (%s)\n' "$TARGET"

AUTH_HEADER_FILE="$WORK_DIR/auth.hdr"
: > "$AUTH_HEADER_FILE"
chmod 600 "$AUTH_HEADER_FILE"

case "$BASE_URL" in
  https://api.weareinbodyai.com/downloads/*)
    TOKEN="$(acquire_entra_token)"
    [ -n "$TOKEN" ] || fail "InBody 사내 로그인 토큰을 받지 못했습니다."
    printf 'Authorization: Bearer %s\n' "$TOKEN" > "$AUTH_HEADER_FILE"
    unset TOKEN
    printf '✓ InBody 사내 인증 완료\n'
    ;;
esac

MANIFEST_PATH="$WORK_DIR/manifest.json"
curl -fsSL --max-time 20 -H "@$AUTH_HEADER_FILE" \
  "$BASE_URL/manifest.json" -o "$MANIFEST_PATH" \
  || fail "manifest.json을 다운로드하지 못했습니다 ($BASE_URL/manifest.json)."

ARTIFACT_INFO="$(/usr/bin/perl - "$MANIFEST_PATH" "$TARGET" <<'PARSE_MANIFEST'
use strict;
use warnings;
use JSON::PP qw(decode_json);
my ($file, $target) = @ARGV;
open my $fh, '<', $file or die "open failed";
local $/;
my $m = decode_json(<$fh>);
my $entry = $m->{artifacts}{$target} or die "대상 플랫폼($target) 아티팩트가 없습니다.\n";
my $item = $entry->{zip} || $entry->{dmg} or die "zip/dmg 항목을 찾을 수 없습니다.\n";
my $name = $item->{file} // '';
die "안전하지 않은 파일명: $name\n" if $name eq '' || $name =~ m{[/\\]} || $name =~ /\.\./;
my $sha = $item->{sha256} // '';
my $ver = $m->{version} // '';
print "$ver\t$name\t$sha\n";
PARSE_MANIFEST
)"

IFS=$'\t' read -r VERSION ARTIFACT_FILE EXPECTED_SHA <<< "$ARTIFACT_INFO"
printf '대상 버전: %s (%s)\n' "$VERSION" "$ARTIFACT_FILE"

PKG_PATH="$WORK_DIR/$ARTIFACT_FILE"
printf '패키지 다운로드 중...\n'
curl -fL --progress-bar --max-time 300 -H "@$AUTH_HEADER_FILE" \
  "$BASE_URL/$ARTIFACT_FILE" -o "$PKG_PATH" \
  || fail "설치 패키지 다운로드에 실패했습니다."
rm -f "$AUTH_HEADER_FILE"

if [ -n "$EXPECTED_SHA" ]; then
  ACTUAL_SHA="$(shasum -a 256 "$PKG_PATH" | awk '{print $1}')"
  [ "$ACTUAL_SHA" = "$EXPECTED_SHA" ] \
    || fail "SHA-256 무결성 검증 실패 (expected $EXPECTED_SHA, actual $ACTUAL_SHA)"
  printf '✓ SHA-256 무결성 검증 통과\n'
fi

if [ -z "$INSTALL_DIR" ]; then
  if [ -w "/Applications" ]; then
    INSTALL_DIR="/Applications"
  else
    INSTALL_DIR="$HOME/Applications"
    mkdir -p "$INSTALL_DIR"
  fi
else
  mkdir -p "$INSTALL_DIR"
fi

EXTRACT_DIR="$WORK_DIR/extract"
mkdir -p "$EXTRACT_DIR"
case "$ARTIFACT_FILE" in
  *.zip)
    ditto -xk "$PKG_PATH" "$EXTRACT_DIR"
    APP_SRC="$EXTRACT_DIR/$APP_BUNDLE"
    ;;
  *.dmg)
    MNT_DIR="$WORK_DIR/mnt"
    mkdir -p "$MNT_DIR"
    hdiutil attach -readonly -nobrowse -mountpoint "$MNT_DIR" "$PKG_PATH" >/dev/null
    trap 'hdiutil detach "$MNT_DIR" -quiet 2>/dev/null || true; rm -rf "$WORK_DIR"' EXIT
    APP_SRC="$MNT_DIR/$APP_BUNDLE"
    ;;
  *) fail "지원하지 않는 패키지 형식입니다: $ARTIFACT_FILE" ;;
esac

[ -d "$APP_SRC" ] || fail "패키지 내부에서 $APP_BUNDLE을 찾을 수 없습니다."

TARGET_APP="$INSTALL_DIR/$APP_BUNDLE"
BACKUP_APP="$INSTALL_DIR/.${APP_BUNDLE}.backup.$$"
rm -rf "$BACKUP_APP"
if [ -d "$TARGET_APP" ]; then
  mv "$TARGET_APP" "$BACKUP_APP"
fi
if ditto "$APP_SRC" "$TARGET_APP"; then
  rm -rf "$BACKUP_APP"
else
  rm -rf "$TARGET_APP"
  [ -d "$BACKUP_APP" ] && mv "$BACKUP_APP" "$TARGET_APP"
  fail "앱 설치 복사 중 오류가 발생했습니다."
fi

printf '\n✓ InBody AI 설치 완료: %s\n' "$TARGET_APP"

if [ "$SKIP_KEY" -eq 0 ]; then
  CODEX_ENV="${CODEX_HOME:-$HOME/.codex}/.env"
  if [ -n "${APIM_API_KEY:-}" ] || ([ -f "$CODEX_ENV" ] && ! [ -L "$CODEX_ENV" ] && grep -Eq '^[[:space:]]*(export[[:space:]]+)?APIM_API_KEY=[0-9a-fA-F]{32}[[:space:]]*$' "$CODEX_ENV"); then
    printf '✓ 기존 InBody APIM 키가 감지되었습니다 — 앱 실행 시 바로 연결됩니다.\n'
  else
    printf 'ℹ 처음 사용하시는 경우 앱 실행 후 %s 에서 발급받은 32자리 APIM 키를 붙여넣으세요.\n' "$PORTAL_URL"
  fi
fi

if [ "$LAUNCH" -eq 1 ]; then
  open -a "$TARGET_APP"
fi
