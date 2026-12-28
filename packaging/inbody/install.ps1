# InBody AI Desktop one-line installer for Windows (zero Node.js dependency).
# Usage:
#   irm https://api.weareinbodyai.com/downloads/ai-desktop/install.ps1 | iex
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function New-InBodyHttpClient([int]$TimeoutSeconds = 30) {
  if ($PSVersionTable.PSEdition -eq 'Desktop') {
    Add-Type -AssemblyName System.Net.Http
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  }
  $handler = [System.Net.Http.HttpClientHandler]::new()
  $handler.AllowAutoRedirect = $false
  $handler.UseCookies = $false
  $client = [System.Net.Http.HttpClient]::new($handler)
  $client.Timeout = [TimeSpan]::FromSeconds($TimeoutSeconds)
  $client.DefaultRequestHeaders.UserAgent.ParseAdd('InBody-AI-Installer/1.0')
  return $client
}

function Get-InBodyJsonProp($Object, [string]$Name) {
  if ($null -eq $Object) { return $null }
  $prop = $Object.PSObject.Properties[$Name]
  if ($null -ne $prop) { return $prop.Value }
  return $null
}

function ConvertTo-InBodyBase64Url([byte[]]$Bytes) {
  return [Convert]::ToBase64String($Bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Read-InBodyLoopbackHeaders($Stream, [byte[]]$Buffer, $Clock, [long]$Deadline) {
  $count = 0
  while ($count -lt $Buffer.Length) {
    $remaining = $Deadline - $Clock.ElapsedMilliseconds
    if ($remaining -le 0) { return $null }
    $Stream.ReadTimeout = [int][Math]::Min($remaining, 3000L)
    $start = [Math]::Max(0, $count - 3)
    $read = $Stream.Read($Buffer, $count, $Buffer.Length - $count)
    if ($read -eq 0) { return $null }
    $count += $read
    for ($i = $start; $i -le ($count - 4); $i++) {
      if ($Buffer[$i] -eq 13 -and $Buffer[$i + 1] -eq 10 -and $Buffer[$i + 2] -eq 13 -and $Buffer[$i + 3] -eq 10) {
        return [Text.Encoding]::ASCII.GetString($Buffer, 0, $i)
      }
    }
  }
  return $null
}

function Send-InBodyLoopbackHtml($Stream, [int]$StatusCode, [string]$Reason, [string]$Html) {
  $body = [Text.Encoding]::UTF8.GetBytes($Html)
  $head = [Text.Encoding]::ASCII.GetBytes(
    "HTTP/1.1 $StatusCode $Reason`r`nContent-Type: text/html; charset=utf-8`r`nContent-Length: $($body.Length)`r`nCache-Control: no-store`r`nReferrer-Policy: no-referrer`r`nX-Content-Type-Options: nosniff`r`nConnection: close`r`n`r`n"
  )
  $Stream.WriteTimeout = 2000
  $Stream.Write($head, 0, $head.Length)
  $Stream.Write($body, 0, $body.Length)
  $Stream.Flush()
}

function Parse-InBodyLoopbackCallback([string]$Headers, [uri]$RedirectUri, [string]$ExpectedState) {
  $lines = $Headers -split "`r`n"
  if ($lines.Length -lt 1) { return $null }
  $req = [regex]::Match($lines[0], '\AGET ([^ ?]+)(?:\?([\x21-\x22\x24-\x7e]+))? HTTP/1\.[01]\z')
  if (-not $req.Success) { return $null }
  if (-not [string]::Equals($req.Groups[1].Value, $RedirectUri.AbsolutePath, [StringComparison]::Ordinal)) {
    return [pscustomobject]@{ Ignored = $true }
  }
  $hostSeen = $false
  for ($i = 1; $i -lt $lines.Length; $i++) {
    if ($lines[$i].StartsWith('Host:', [StringComparison]::OrdinalIgnoreCase)) {
      if ($hostSeen -or -not [string]::Equals($lines[$i].Substring(5).Trim(), $RedirectUri.Authority, [StringComparison]::OrdinalIgnoreCase)) {
        return $null
      }
      $hostSeen = $true
    }
  }
  if (-not $hostSeen -or -not $req.Groups[2].Success) { return $null }

  $fields = [Collections.Generic.Dictionary[string, string]]::new([StringComparer]::Ordinal)
  foreach ($pair in $req.Groups[2].Value.Split('&')) {
    $sep = $pair.IndexOf('=')
    if ($sep -lt 1 -or $pair -match '%(?![0-9A-Fa-f]{2})') { return $null }
    $k = [Net.WebUtility]::UrlDecode($pair.Substring(0, $sep))
    if ($fields.ContainsKey($k)) { return $null }
    $fields.Add($k, [Net.WebUtility]::UrlDecode($pair.Substring($sep + 1)))
  }
  if (-not $fields.ContainsKey('state') -or -not [string]::Equals($fields['state'], $ExpectedState, [StringComparison]::Ordinal)) {
    return [pscustomobject]@{ Ignored = $false; Denied = $true; Error = 'state_mismatch' }
  }
  if ($fields.ContainsKey('error')) {
    return [pscustomobject]@{ Ignored = $false; Denied = $true; Error = $fields['error'] }
  }
  if (-not $fields.ContainsKey('code') -or -not $fields['code']) { return $null }
  return [pscustomobject]@{ Ignored = $false; Denied = $false; Code = $fields['code'] }
}

function Get-InBodyEntraToken([string]$Authority, [string]$ClientId, [string]$Scope) {
  if ($env:INBODY_INSTALLER_TOKEN) {
    return $env:INBODY_INSTALLER_TOKEN.Trim()
  }
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $vBytes = New-Object byte[] 32
    $sBytes = New-Object byte[] 24
    $rng.GetBytes($vBytes)
    $rng.GetBytes($sBytes)
    $verifier = ConvertTo-InBodyBase64Url $vBytes
    $state = ConvertTo-InBodyBase64Url $sBytes
  } finally {
    $rng.Dispose()
  }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $challenge = ConvertTo-InBodyBase64Url ($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($verifier)))
  } finally {
    $sha.Dispose()
  }

  $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
  $listener.ExclusiveAddressUse = $true
  $listener.Start()
  $code = $null
  $redirectUri = "http://localhost:$($listener.LocalEndpoint.Port)/inbody-installer/callback"
  $redirectObj = [uri]$redirectUri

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
    $authUrl = "$Authority/authorize?$qs"
    Write-Host 'Sign in with your InBody company account (Microsoft 365) in your browser...'
    try {
      Start-Process -FilePath $authUrl -ErrorAction Stop
    } catch {
      Write-Host "Could not open browser automatically. Open this URL manually:`n$authUrl"
    }

    $clock = [Diagnostics.Stopwatch]::StartNew()
    $deadline = 300000L
    $buffer = [byte[]]::new(16384)

    while ($clock.ElapsedMilliseconds -lt $deadline) {
      if (-not $listener.Pending()) {
        Start-Sleep -Milliseconds 100
        continue
      }
      $conn = $listener.AcceptTcpClient()
      try {
        $stream = $null
        $rawHeaders = $null
        try {
          $stream = $conn.GetStream()
          $connDeadline = [Math]::Min($deadline, $clock.ElapsedMilliseconds + 3000L)
          $rawHeaders = Read-InBodyLoopbackHeaders $stream $buffer $clock $connDeadline
        } catch {
          # Ignore speculative browser preconnects or aborted sockets.
          $rawHeaders = $null
        }
        if (-not $rawHeaders) { continue }
        $parsed = Parse-InBodyLoopbackCallback $rawHeaders $redirectObj $state
        if ($null -eq $parsed -or $parsed.Ignored) {
          try {
            Send-InBodyLoopbackHtml $stream 404 'Not Found' '<html><body>Not found</body></html>'
          } catch {}
          continue
        }
        if ($parsed.Denied) {
          try {
            Send-InBodyLoopbackHtml $stream 400 'Bad Request' '<html><meta charset=utf-8><body><h3>InBody sign-in failed</h3></body></html>'
          } catch {}
          throw "InBody Entra sign-in failed: $($parsed.Error)"
        }
        try {
          Send-InBodyLoopbackHtml $stream 200 'OK' '<html><meta charset=utf-8><body style="font-family:sans-serif;background:#1e0710;color:#fff;display:grid;place-items:center;height:100vh"><div><h2>InBody sign-in complete</h2><p>You can close this tab and return to PowerShell.</p></div></body></html>'
        } catch {}
        $code = $parsed.Code
        break
      } finally {
        $conn.Close()
      }
    }
    if (-not $code) {
      throw 'InBody Entra sign-in timed out after 5 minutes. Please try again.'
    }
  } finally {
    $listener.Stop()
  }

  $client = New-InBodyHttpClient 30
  try {
    $form = [Collections.Generic.Dictionary[string, string]]::new()
    $form.Add('client_id', $ClientId)
    $form.Add('grant_type', 'authorization_code')
    $form.Add('code', $code)
    $form.Add('redirect_uri', $redirectUri)
    $form.Add('code_verifier', $verifier)
    $form.Add('scope', $Scope)
    $content = [System.Net.Http.FormUrlEncodedContent]::new($form)
    $resp = $client.PostAsync("$Authority/token", $content).GetAwaiter().GetResult()
    $body = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    if (-not $resp.IsSuccessStatusCode) {
      $errCode = ''
      try {
        $errObj = $body | ConvertFrom-Json
        $errCode = [string](Get-InBodyJsonProp $errObj 'error')
      } catch {}
      $suffix = if ($errCode) { " ($errCode)" } else { '' }
      throw "Microsoft token exchange failed (HTTP $([int]$resp.StatusCode))$suffix."
    }
    $tokenObj = $body | ConvertFrom-Json
    $accessToken = Get-InBodyJsonProp $tokenObj 'access_token'
    if (-not $accessToken) {
      throw 'Microsoft token response did not include access_token.'
    }
    return [string]$accessToken
  } finally {
    $client.Dispose()
  }
}

function Invoke-InBodyDownload([string]$Url, [string]$BearerToken, [string]$OutFile, [int]$TimeoutSeconds = 600) {
  $client = New-InBodyHttpClient $TimeoutSeconds
  try {
    $req = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, $Url)
    if ($BearerToken) {
      $req.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $BearerToken)
    }
    $resp = $client.SendAsync($req, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    $status = [int]$resp.StatusCode
    if ($status -ne 200) {
      $errPreview = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
      if ($errPreview.Length -gt 200) { $errPreview = $errPreview.Substring(0, 200) }
      throw "Download request failed for $Url (HTTP $status): $errPreview"
    }
    if ($OutFile) {
      $src = $resp.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
      $dst = [IO.File]::Create($OutFile)
      try {
        $src.CopyTo($dst)
      } finally {
        $dst.Dispose()
        $src.Dispose()
      }
      return $null
    }
    return $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
  } finally {
    $client.Dispose()
  }
}

function Test-InBodyHexKey([string]$Value) {
  if (-not $Value) { return $false }
  return $Value.Trim() -match '^[0-9a-fA-F]{32}$'
}

function Test-InBodyEnvVarKey([string]$Name) {
  if (-not $Name -or $Name -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { return $false }
  foreach ($scope in @('Process', 'User', 'Machine')) {
    $val = [Environment]::GetEnvironmentVariable($Name, $scope)
    if (Test-InBodyHexKey $val) { return $true }
  }
  return $false
}

function Test-InBodyExistingKey {
  if (Test-InBodyEnvVarKey 'APIM_API_KEY') { return $true }
  $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
  $codexEnv = Join-Path $codexHome '.env'
  if (Test-Path -LiteralPath $codexEnv -PathType Leaf) {
    $envItem = Get-Item -LiteralPath $codexEnv -ErrorAction SilentlyContinue
    if ($envItem -and -not ($envItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $envItem.Length -le 65536) {
      if (Select-String -LiteralPath $codexEnv -Pattern '^\s*(export\s+)?APIM_API_KEY\s*=\s*[''"]?[0-9a-fA-F]{32}[''"]?\s*$' -Quiet) {
        return $true
      }
    }
  }
  $codexCfg = Join-Path $codexHome 'config.toml'
  if (Test-Path -LiteralPath $codexCfg -PathType Leaf) {
    $cfgItem = Get-Item -LiteralPath $codexCfg -ErrorAction SilentlyContinue
    if ($cfgItem -and -not ($cfgItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $cfgItem.Length -le 65536) {
      $inProvider = $false
      $inBodyHost = $false
      $envVarName = ''
      $hasInline = $false
      foreach ($rawLine in (Get-Content -LiteralPath $codexCfg -ErrorAction SilentlyContinue)) {
        $line = $rawLine.Trim()
        if (-not $line -or $line.StartsWith('#')) { continue }
        if ($line -match '^\[([^\]]+)\]') {
          if ($inProvider -and $inBodyHost -and ($hasInline -or (Test-InBodyEnvVarKey $envVarName))) {
            return $true
          }
          $sec = $Matches[1].Trim()
          $inProvider = ($sec -match '^model_providers\.[A-Za-z0-9_-]+$')
          $inBodyHost = $false
          $envVarName = ''
          $hasInline = $false
          continue
        }
        if (-not $inProvider) { continue }
        if ($line -match '^base_url\s*=\s*[''"](https://(?:api\.weareinbodyai\.com|inbodyairesourcemanagement(?:-[a-z0-9-]+)?\.azure-api\.net)/codex/[^''"]*)[''"]') {
          $inBodyHost = $true
        } elseif ($line -match '^env_http_headers\s*=\s*\{.*[''"]api-key[''"]\s*=\s*[''"]([A-Za-z_][A-Za-z0-9_]*)[''"]') {
          $envVarName = $Matches[1]
        } elseif ($line -match '^http_headers\s*=\s*\{.*[''"]api-key[''"]\s*=\s*[''"]([0-9a-fA-F]{32})[''"]') {
          $hasInline = $true
        }
      }
      if ($inProvider -and $inBodyHost -and ($hasInline -or (Test-InBodyEnvVarKey $envVarName))) {
        return $true
      }
    }
  }
  return $false
}

function Install-InBodyAIDesktop([string]$BaseUrl = '', [bool]$Silent = $false, [bool]$SkipKey = $false) {
  $tenantId = '547afe76-db4a-45d9-9af8-c970051a4c7d'
  $clientId = 'e530089f-b183-4f7c-adc8-f130e619920e'
  $scope = 'api://460fda2b-e82c-453b-af09-b2257ff9cd4e/Installer.Download'
  $authority = "https://login.microsoftonline.com/$tenantId/oauth2/v2.0"
  $portalUrl = 'https://developer.weareinbodyai.com'

  if (-not $BaseUrl) {
    $BaseUrl = if ($env:INBODY_AI_DOWNLOAD_URL) { $env:INBODY_AI_DOWNLOAD_URL } else { 'https://api.weareinbodyai.com/downloads/ai-desktop' }
  }
  $BaseUrl = $BaseUrl.Trim().TrimEnd('/')
  if ($BaseUrl -match '\s' -or ($BaseUrl -notmatch '^https://' -and $BaseUrl -notmatch '^http://(127\.0\.0\.1|localhost)(:|/)')) {
    throw "Invalid or non-HTTPS download URL: $BaseUrl"
  }

  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $target = "win32-$arch"
  Write-Host "`nStarting InBody AI Desktop installer ($target)..."

  $token = ''
  if ($BaseUrl -match '^https://api\.weareinbodyai\.com/downloads/') {
    $token = Get-InBodyEntraToken $authority $clientId $scope
    Write-Host '[OK] InBody Entra sign-in complete.'
  }

  $manifestText = Invoke-InBodyDownload "$BaseUrl/manifest.json" $token '' 20
  $manifest = $manifestText | ConvertFrom-Json
  $artifacts = Get-InBodyJsonProp $manifest 'artifacts'
  $platformEntry = Get-InBodyJsonProp $artifacts $target
  if (-not $platformEntry -and $target -eq 'win32-arm64') {
    $platformEntry = Get-InBodyJsonProp $artifacts 'win32-x64'
  }
  $exeEntry = Get-InBodyJsonProp $platformEntry 'exe'
  if (-not $exeEntry) {
    $available = if ($artifacts) { (@($artifacts.PSObject.Properties | ForEach-Object { $_.Name }) -join ', ') } else { 'none' }
    throw "No Windows installer ($target) is published in manifest.json yet (available: $available). Build and upload InBody-AI-*-win-x64-Setup.exe via packaging/inbody/azure-pipelines.yml."
  }
  $fileName = [string](Get-InBodyJsonProp $exeEntry 'file')
  if (-not $fileName -or $fileName -match '[/\\]' -or $fileName.Contains('..') -or -not $fileName.EndsWith('.exe')) {
    throw "Unsafe installer filename in manifest: $fileName"
  }
  $expectedSha = [string](Get-InBodyJsonProp $exeEntry 'sha256')
  $version = [string](Get-InBodyJsonProp $manifest 'version')

  Write-Host "Target release: $version ($fileName)"
  $work = Join-Path ([IO.Path]::GetTempPath()) ('inbody-ai-install-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $work -Force | Out-Null
  try {
    $setupExe = Join-Path $work $fileName
    Write-Host 'Downloading installer...'
    Invoke-InBodyDownload "$BaseUrl/$fileName" $token $setupExe 600
    $token = ''

    if ($expectedSha) {
      $actualSha = (Get-FileHash -Path $setupExe -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($actualSha -ne $expectedSha.ToLowerInvariant()) {
        throw "SHA-256 verification failed (expected $expectedSha, actual $actualSha)"
      }
      Write-Host '[OK] SHA-256 integrity verified.'
    }

    $argsList = if ($Silent) { @('/S') } else { @() }
    Write-Host 'Launching InBody AI installer...'
    $proc = if ($argsList.Length -gt 0) {
      Start-Process -FilePath $setupExe -ArgumentList $argsList -Wait -PassThru
    } else {
      Start-Process -FilePath $setupExe -Wait -PassThru
    }
    if ($proc.ExitCode -ne 0) {
      throw "Installer exited with code $($proc.ExitCode)."
    }
    Write-Host "`n[OK] InBody AI Desktop installation complete."
    if (-not $SkipKey) {
      if (Test-InBodyExistingKey) {
        Write-Host '[OK] Existing InBody APIM_API_KEY detected - launch InBody AI to connect immediately.'
      } else {
        Write-Host "[INFO] First-time setup: get your 32-hex APIM key from $portalUrl and paste it in InBody AI."
      }
    }
  } finally {
    Remove-Item -Path $work -Recurse -Force -ErrorAction SilentlyContinue
  }
}

$silentFlag = ($env:INBODY_AI_SILENT -eq '1' -or $env:INBODY_AI_SILENT -eq 'true')
$skipKeyFlag = ($env:INBODY_AI_SKIP_KEY -eq '1' -or $env:INBODY_AI_SKIP_KEY -eq 'true')
Install-InBodyAIDesktop '' $silentFlag $skipKeyFlag
