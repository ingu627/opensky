# InBody AI Desktop one-line installer for Windows (zero Node.js dependency).
# Usage:
#   irm https://api.weareinbodyai.com/downloads/ai-desktop/install.ps1 | iex
param(
  [string]$BaseUrl = $(if ($env:INBODY_AI_DOWNLOAD_URL) { $env:INBODY_AI_DOWNLOAD_URL } else { 'https://api.weareinbodyai.com/downloads/ai-desktop' }),
  [switch]$Silent,
  [switch]$SkipKey
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$TenantId = '547afe76-db4a-45d9-9af8-c970051a4c7d'
$ClientId = 'e530089f-b183-4f7c-adc8-f130e619920e'
$Scope = 'api://460fda2b-e82c-453b-af09-b2257ff9cd4e/Installer.Download'
$Authority = "https://login.microsoftonline.com/$TenantId/oauth2/v2.0"
$PortalUrl = 'https://developer.weareinbodyai.com'

$BaseUrl = $BaseUrl.TrimEnd('/')
if ($BaseUrl -notmatch '^https://' -and $BaseUrl -notmatch '^http://(127\.0\.0\.1|localhost)(:|/)') {
  throw "보안상 HTTPS URL만 허용됩니다: $BaseUrl"
}

$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
$target = "win32-$arch"
Write-Host "`nInBody AI Desktop 설치를 시작합니다 ($target)"

function ConvertTo-Base64Url([byte[]]$Bytes) {
  return [Convert]::ToBase64String($Bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Get-InBodyEntraToken {
  if ($env:INBODY_INSTALLER_TOKEN) {
    return $env:INBODY_INSTALLER_TOKEN.Trim()
  }
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $vBytes = New-Object byte[] 32; $rng.GetBytes($vBytes)
  $sBytes = New-Object byte[] 24; $rng.GetBytes($sBytes)
  $verifier = ConvertTo-Base64Url $vBytes
  $state = ConvertTo-Base64Url $sBytes
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $challenge = ConvertTo-Base64Url ($sha.ComputeHash([System.Text.Encoding]::ASCII.GetBytes($verifier)))

  $tcp = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
  $tcp.Start()
  $port = $tcp.LocalEndpoint.Port
  $tcp.Stop()

  $prefix = "http://localhost:$port/inbody-installer/"
  $redirectUri = "http://localhost:$port/inbody-installer/callback"
  $listener = New-Object System.Net.HttpListener
  $listener.Prefixes.Add($prefix)
  $listener.Start()

  try {
    $qs = @(
      "client_id=$([Uri]::EscapeDataString($ClientId))"
      'response_type=code'
      'response_mode=query'
      "redirect_uri=$([Uri]::EscapeDataString($redirectUri))"
      "scope=$([Uri]::EscapeDataString($Scope))"
      "state=$([Uri]::EscapeDataString($state))"
      'code_challenge_method=S256'
      "code_challenge=$([Uri]::EscapeDataString($challenge))"
    ) -join '&'
    Write-Host '브라우저에서 InBody 회사 계정(Microsoft 365)으로 로그인하세요...'
    Start-Process "$Authority/authorize?$qs"

    $ctxTask = $listener.GetContextAsync()
    if (-not $ctxTask.Wait(300000)) {
      throw '사내 로그인 시간이 초과되었습니다. 다시 시도해 주세요.'
    }
    $ctx = $ctxTask.Result
    $query = [System.Web.HttpUtility]::ParseQueryString($ctx.Request.Url.Query)
    $err = $query['error']
    $gotState = $query['state']
    $code = $query['code']
    if ($err -or $gotState -ne $state -or -not $code) {
      $buf = [System.Text.Encoding]::UTF8.GetBytes('<html><meta charset=utf-8><body><h3>로그인 실패</h3></body></html>')
      $ctx.Response.StatusCode = 400
      $ctx.Response.ContentType = 'text/html; charset=utf-8'
      $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
      $ctx.Response.Close()
      throw "사내 로그인 실패: $err"
    }
    $okHtml = '<html><meta charset=utf-8><body style="font-family:sans-serif;background:#1e0710;color:#fff;display:grid;place-items:center;height:100vh"><div><h2>InBody 사내 로그인 완료</h2><p>이 창을 닫고 PowerShell로 돌아가세요.</p></div></body></html>'
    $buf = [System.Text.Encoding]::UTF8.GetBytes($okHtml)
    $ctx.Response.StatusCode = 200
    $ctx.Response.ContentType = 'text/html; charset=utf-8'
    $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
    $ctx.Response.Close()

    $tokenResp = Invoke-RestMethod -Method Post -Uri "$Authority/token" -ContentType 'application/x-www-form-urlencoded' -Body @{
      client_id     = $ClientId
      grant_type    = 'authorization_code'
      code          = $code
      redirect_uri  = $redirectUri
      code_verifier = $verifier
      scope         = $Scope
    }
    if (-not $tokenResp.access_token) {
      throw 'Microsoft 액세스 토큰을 받지 못했습니다.'
    }
    return $tokenResp.access_token
  } finally {
    $listener.Stop()
  }
}

$headers = @{}
if ($BaseUrl -match '^https://api\.weareinbodyai\.com/downloads/') {
  Add-Type -AssemblyName System.Web
  $token = Get-InBodyEntraToken
  $headers['Authorization'] = "Bearer $token"
  Write-Host '✓ InBody 사내 인증 완료'
}

$manifest = Invoke-RestMethod -Uri "$BaseUrl/manifest.json" -Headers $headers -TimeoutSec 20
$platformEntry = $manifest.artifacts.$target
if (-not $platformEntry -or -not $platformEntry.exe) {
  throw "manifest.json에 현재 환경($target)용 Windows 설치 파일이 아직 등록되지 않았습니다."
}
$fileName = [string]$platformEntry.exe.file
if ($fileName -match '[/\\]' -or $fileName.Contains('..') -or -not $fileName.EndsWith('.exe')) {
  throw "안전하지 않은 설치 파일명입니다: $fileName"
}
$expectedSha = [string]$platformEntry.exe.sha256

Write-Host "대상 버전: $($manifest.version) ($fileName)"
$work = Join-Path ([IO.Path]::GetTempPath()) ("inbody-ai-install-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work -Force | Out-Null
try {
  $setupExe = Join-Path $work $fileName
  Write-Host '설치 파일 다운로드 중...'
  Invoke-WebRequest -Uri "$BaseUrl/$fileName" -Headers $headers -OutFile $setupExe -TimeoutSec 300
  $headers.Clear()

  if ($expectedSha) {
    $actualSha = (Get-FileHash -Path $setupExe -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualSha -ne $expectedSha.ToLowerInvariant()) {
      throw "SHA-256 무결성 검증 실패 (expected $expectedSha, actual $actualSha)"
    }
    Write-Host '✓ SHA-256 무결성 검증 통과'
  }

  $argsList = if ($Silent) { @('/S') } else { @() }
  Write-Host 'InBody AI 설치 프로그램을 실행합니다...'
  $proc = Start-Process -FilePath $setupExe -ArgumentList $argsList -Wait -PassThru
  if ($proc.ExitCode -ne 0) {
    throw "설치 프로그램이 오류 코드 $($proc.ExitCode)로 종료되었습니다."
  }
  Write-Host "`n✓ InBody AI 설치가 완료되었습니다."
  if (-not $SkipKey) {
    $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
    $codexEnv = Join-Path $codexHome '.env'
    $hasKey = [bool]$env:APIM_API_KEY -or ((Test-Path $codexEnv) -and (Select-String -Path $codexEnv -Pattern '^\s*(export\s+)?APIM_API_KEY=[0-9a-fA-F]{32}\s*$' -Quiet))
    if ($hasKey) {
      Write-Host '✓ 기존 InBody APIM 키가 감지되었습니다 — 앱 실행 시 바로 연결됩니다.'
    } else {
      Write-Host "ℹ 처음 사용하시는 경우 앱 실행 후 $PortalUrl 에서 발급받은 32자리 APIM 키를 붙여넣으세요."
    }
  }
} finally {
  Remove-Item -Path $work -Recurse -Force -ErrorAction SilentlyContinue
}
