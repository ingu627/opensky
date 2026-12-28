# InBody AI Desktop (Opensky 기반 · Azure APIM `codex-via-apim-v1`)

InBody 임직원에게 Microsoft Foundry 기반 Azure OpenAI (`codex-via-apim-v1`)를 통해 OpenAI Skydive 대안인 **InBody AI** 데스크톱 에이전트를 자체 브랜딩·패키징(`npx` 원클릭 설치 포함)하여 배포하기 위한 가이드입니다.

## 아키텍처 개요

기존 Opensky의 ChatGPT 연동은 OpenAI 소비자/팀 계정 OAuth(`auth.openai.com`)와 Codex CLI에 종속되며, 일반 Custom Server 모드는 `/chat/completions`와 `Authorization: Bearer` 헤더를 사용합니다.

반면 InBody의 `codex-via-apim-v1` 게이트웨이는 다음과 같은 사내 표준 계약을 따릅니다.

| 항목 | `codex-via-apim-v1` 계약 | Opensky (`app/inbody.js`) 구현 |
| --- | --- | --- |
| 게이트웨이 주소 | `https://api.weareinbodyai.com/codex/openai/v1` (Azure Front Door 경유) | `InBodyAI.base`에 고정 (타 호스트로 키 유출 방지) |
| 인증 헤더 | `api-key: <APIM 구독 키>` (`bearer: null`) | `static authHeader = "api-key"` (`Authorization` 미전송) |
| 환경 변수 | `APIM_API_KEY` (`~/.codex/.env`, `~/.codex/config.toml` 및 환경 변수 표준과 동일) | 시작 시 환경 변수 또는 `$CODEX_HOME/.env` · InBody 게이트웨이용 `$CODEX_HOME/config.toml`(기업 빌드)에서 메인 프로세스만 읽고 자식 프로세스 환경에서 즉시 격리 |
| 와이어 프로토콜 | OpenAI Responses API (`POST /responses`, SSE 스트리밍) | `OpenAI` Responses 클라이언트 상속 (`stream: true`, `store: false`) |
| 차단 헤더 | `x-stainless-*` 차단 (`403 sdk_not_allowed`) | 네이티브 `fetch` 사용으로 해당 헤더 미전송 |
| 모델 탐색/키 검증/할당량 | `GET /models`, `GET /models/{model}`, `GET /quota` (APIM 로컬 응답, 일일 쿼터 미차감) | 키 검증, `더 많은 모델`(호출 가중치 표시), `내 AI` 잔여 호출 표시에서 무과금 호출 |
| 리전 고정 & 프롬프트 캐시 | `prompt_cache_key` 기반 sticky lane (`04`/`eus`) 및 self-heal | 세션별 `opensky-<uuid>` `prompt_cache_key` 자동 전송 |
| 음성 인식 | 음성 오디오 외부 전송 불필요 | 내장 로컬 Whisper 서버로 기기 내 텍스트 변환 |
| 자동 업데이트 | 사내 커스텀 빌드가 외부 GitHub 릴리스로 덮어쓰이면 안 됨 | 기업용 빌드(`openskyCorporate.disablePublicUpdates: true`)에서 GitHub 자동 업데이트 비활성화 |

## 지원 모델 (`codex-via-apim-v1`)

| 모델 ID | 표시 이름 | 일일 호출 가중치 | 용도 |
| --- | --- | --- | --- |
| `gpt-6.1-terra` | GPT-6.1 Terra | `0.5x` (기본 권장) | 빠른 화면 인식 및 데스크톱 제어 |
| `gpt-6.2-sol` | GPT-6.2 Sol | `1.0x` | 복잡한 다단계 작업 |
| `gpt-6.3-astra` | GPT-6.3 Astra | `4.0x` | 고난도 추론 작업 |
| `gpt-6-sol` | GPT-6 Sol | `1.0x` | InBody 표준 모델 |
| `gpt-6-luna` | GPT-6 Luna | `0.0x` | 무제한 대체(fallback) 모델 |

그 외 APIM 카탈로그에 등록된 모든 Responses 지원 모델(`gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-6-astra` 등)은 **설정 → 내 AI → 더 많은 모델**에서 실시간 조회하여 선택할 수 있습니다.

## 임직원 원클릭 설치

- **일반 임직원 가이드**: 비개발자 임직원 배포용 안내서는 [docs/inbody-employee-guide.md](inbody-employee-guide.md)를 그대로 사내 공지·노션·팀즈에 공유할 수 있습니다.
- **macOS 1줄 설치 (Node.js 불필요)**:
  ```bash
  curl -fsSL https://api.weareinbodyai.com/downloads/ai-desktop/install.sh | bash
  ```
- **Windows PowerShell 1줄 설치 (Node.js 불필요)**:
  ```powershell
  irm https://api.weareinbodyai.com/downloads/ai-desktop/install.ps1 | iex
  ```
- **개발자용 `npx` 설치 (Azure Artifacts `@inbodyai/ai-desktop`)**:
  ```bash
  # 최초 1회 ~/.npmrc 에 스코프 등록:
  # @inbodyai:registry=https://pkgs.dev.azure.com/inbodyai-devops/_packaging/inbodyai-devops/npm/registry/

  npx @inbodyai/ai-desktop
  npx @inbodyai/ai-desktop --check
  npx @inbodyai/ai-desktop --uninstall
  ```

모든 설치 방식은 `https://api.weareinbodyai.com/downloads/ai-desktop/`(Azure Front Door → 전용 APIM API `inbody-ai-desktop-downloads` → Private Blob Storage `ibdchatgptdlpilot/installers/ai-desktop/`)을 통해 InBody Entra 정직원(`acct=0`) 인증과 SHA-256 무결성 검증을 거칩니다.

> 멀티 OS 자동 빌드·업로드 CI 정의는 [packaging/inbody/azure-pipelines.yml](../packaging/inbody/azure-pipelines.yml)에 포함되어 있습니다.

## 임직원 수동 설치 및 최초 설정

### 1. 이미 사내 Codex를 사용 중인 임직원 (`APIM_API_KEY` 또는 `~/.codex/.env` 보유)

1. 사내 배포 패키지(macOS `InBody-AI-<version>-mac-<arch>.dmg` 또는 Windows `InBody-AI-<version>-win-<arch>-Setup.exe`)를 설치하고 실행합니다.
   - macOS는 Finder/Spotlight 실행 시에도 기존 `install_byok.sh`가 저장한 `$CODEX_HOME/.env`(`~/.codex/.env`)의 `APIM_API_KEY`를 메인 프로세스에서 안전하게 자동 감지합니다(심볼릭 링크·비정상 값 무시, 렌더러/자식 프로세스 비노출).
2. 마이크 권한 및 음성 테스트 단계를 진행합니다(음성은 PC 내부 Whisper에서만 처리됩니다).
3. **AI 선택** 화면에서 `APIM_API_KEY`가 자동 감지됩니다.
   - 하단의 **InBody AI 유지**를 누르거나, **InBody AI 사용 → 이 Mac/PC의 APIM_API_KEY 사용**을 한 번 클릭하면 별도 키 복사 없이 즉시 연결됩니다.

### 2. 신규 임직원 (키 직접 입력)

1. [InBody AI 개발자 포털](https://developer.weareinbodyai.com)에서 본인 부서 제품의 APIM 구독 키(32자리 16진수)를 복사합니다.
2. Opensky 설정에서 **InBody AI 사용**(또는 **API 키 사용**)을 선택하고 키를 붙여넣습니다.
3. Opensky가 키를 자동으로 **InBody AI**로 인식하고 `GET /models/gpt-6.1-terra`로 무과금 검증한 뒤 OS 키체인(macOS Keychain / Windows DPAPI)에 암호화 저장합니다.

### 3. CLI 사용

```sh
export APIM_API_KEY="<your-apim-key>"
npm run cli -- --provider inbody "현재 화면 요약해줘"
```

## 기업용 패키지 빌드 방법 (IT / AX1 Team)

사전 요구사항: Node.js 24, Git, CMake, C++ 빌드 도구(macOS: Xcode Command Line Tools, Windows: Visual Studio Build Tools C++ 워크로드).

```sh
# 1. 락파일 검증 및 의존성 설치
node scripts/check-lockfile.js
npm ci --ignore-scripts

# 2. 브랜드 에셋 재생성 (SVG 수정 시에만 필요)
npm run assets:inbody

# 3. 전체 단위 테스트 및 포맷 검사
npm run check

# 4. 데스크톱 GUI 스모크 테스트 (일반 + InBody 기업 플로우)
npm run smoke
npm run smoke:inbody

# 5. 언팩(검증용) 기업 빌드 생성 (dist-inbody/)
npm run pack:inbody

# 6. 배포용 설치 파일 + manifest.json + SHA256SUMS.txt + npx 설치 패키지(.tgz) 일괄 생성
npm run dist:inbody
```

빌드 산출물은 `dist-inbody/`에 생성되며 다음 속성이 자동 적용·검증됩니다.

- **InBody AI 전면 리브랜딩**: 공식 InBody 버건디(`#971B2F`) 배경화면·UI 테마·공식 `InBody` 워드마크, 앱 아이콘(`icon.icns` / `icon.ico` / Dock / 작업 표시줄), 메뉴바·트레이 아이콘(`tray.png`), macOS Retina DMG 배경 및 `InBody AI` 제품명 일괄 적용
- **독립 앱 ID**: `com.inbody.ai.desktop` (개인용 Opensky `app.opensky.desktop`과 macOS TCC 권한 및 Windows 설치 경로 분리)
- **`npx` 원클릭 설치 패키지**: [packages/inbody-installer/](../packages/inbody-installer/README.md) (`@inbodyai/ai-desktop`, 외부 의존성 0개)가 `dist-inbody/inbodyai-ai-desktop-<version>.tgz`로 자동 패키징되며, `manifest.json` 및 `SHA256SUMS.txt`를 함께 생성합니다. Azure DevOps Artifacts(`https://pkgs.dev.azure.com/inbodyai-devops/_packaging/inbodyai-devops/npm/registry/`)에 publish되어 임직원이 `npx @inbodyai/ai-desktop` 한 줄로 설치할 수 있습니다.
- **기업용 메타데이터**: `packaging/inbody/config.json`의 `openskyCorporate`가 `app.asar/package.json`에 주입됨
  - 설정 화면에서 **InBody AI**를 기본 권장 옵션으로 배치
  - 업스트림 GitHub(`saadkamal/opensky`) 자동 업데이트 체크 및 덮어쓰기 완전 비활성화
- **무결성 검증**: `scripts/verify-package.js`와 `scripts/pack-inbody.js`가 모든 소스 파일 바이트 일치, 개인 키 미포함, 로컬 Whisper/llama 서버 및 네이티브 바인딩 포함 여부를 자동 확인

### 서명 및 사내 배포 포털 연동

- **macOS**: Apple Developer ID 인증서 및 Notarization 환경 변수를 CI 시크릿으로 주입한 뒤 `npm run dist:inbody` 실행.
- **Windows**: 코드 서명 인증서를 설정한 뒤 `npm run dist:inbody -- --config.win.forceCodeSigning=true` 실행 후 사내 배포 포털에 업로드.
- 서명 키와 APIM 구독 키는 절대 저장소나 패키지에 포함하지 마세요.
