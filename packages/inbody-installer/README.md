# @inbodyai/ai-desktop

InBody 임직원용 **InBody AI Desktop** 원클릭 설치 CLI입니다. 외부 npm 의존성이 없으며(`node >= 20`) OS/아키텍처를 자동 판별해 SHA-256 검증 후 설치합니다.

- **Azure Artifacts 레지스트리**: `https://pkgs.dev.azure.com/inbodyai-devops/_packaging/inbodyai-devops/npm/registry/`

## 임직원 사전 설정 (최초 1회 `.npmrc`)

`~/.npmrc`에 사내 Azure Artifacts 스코프를 연결합니다(인증 토큰은 Azure Artifacts Credential Provider / `vsts-npm-auth` 또는 Azure CLI 토큰으로 주입).

```ini
@inbodyai:registry=https://pkgs.dev.azure.com/inbodyai-devops/_packaging/inbodyai-devops/npm/registry/
always-auth=true
```

## 임직원 실행 방법

```bash
# 사내 Azure Artifacts에서 바로 실행
npx @inbodyai/ai-desktop

# 사내 배포 서버 URL 직접 지정 시
npx @inbodyai/ai-desktop --base-url https://api.weareinbodyai.com/downloads/inbody-ai

# 오프라인/공유폴더 배포 디렉터리(dist-inbody)에서 설치 시
npx @inbodyai/ai-desktop --from /path/to/dist-inbody

# 설치 및 APIM 키 상태 확인
npx @inbodyai/ai-desktop --check

# 제거
npx @inbodyai/ai-desktop --uninstall
```

## 동작 방식

1. OS·아키텍처(`darwin-arm64`, `darwin-x64`, `win32-x64`, `win32-arm64`)를 자동 감지합니다.
2. `manifest.json`에서 해당 플랫폼 설치 패키지(`.zip`/`.dmg` 또는 `Setup.exe`)와 SHA-256 해시를 조회하고 검증합니다.
3. 기존 `APIM_API_KEY` 환경 변수 또는 `~/.codex/.env`가 있으면 재사용하고, 없으면 사내 개발자 포털(`https://developer.weareinbodyai.com`) 키를 안전하게 입력받아 `~/.codex/.env` (`mode 600`)에 저장합니다.
4. macOS는 `/Applications`(권한 없으면 `~/Applications`)에 `InBody AI.app`을 원자적으로 설치하고 실행하며, Windows는 관리자 권한 없이 원클릭 NSIS 설치를 실행합니다.
