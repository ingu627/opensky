# InBody AI Desktop 임직원 설치 및 사용 가이드

**InBody AI Desktop**은 사내 Microsoft Foundry(Azure OpenAI · `codex-via-apim-v1`)와 연동되어, **목소리 또는 텍스트로 PC 화면을 함께 보며 업무를 도와주는 인바디 임직원 전용 데스크톱 AI 어시스턴트**입니다.

- 음성 인식은 PC 내부(로컬 Whisper)에서 처리되며 음성 녹음 파일이 외부로 전송되지 않습니다.
- 메일 발송·삭제·결제 등 중요한 동작은 반드시 화면 미리보기 승인 팝업으로 임직원의 확인을 거칩니다.
- 작업 중 언제든 `Esc` 키 또는 흰색 **중지(■)** 버튼을 눌러 즉시 중단할 수 있습니다.

---

## 1. 설치 방법 (1분 완료)

### 방법 A. macOS 일반 임직원 — 터미널 1줄 설치 (권장, Node.js 불필요)

1. `Spotlight (⌘ + Space)`에서 **터미널(Terminal)**을 실행합니다.
2. 아래 한 줄을 복사해 붙여넣고 `Enter`를 누릅니다.
   ```bash
   curl -fsSL https://api.weareinbodyai.com/downloads/ai-desktop/install.sh | bash
   ```
3. 브라우저가 자동으로 열리면 **인바디 회사 계정(Microsoft 365)**으로 로그인합니다.
4. 무결성 검증(SHA-256) 후 `/Applications/InBody AI.app`(또는 `~/Applications/InBody AI.app`)에 자동 설치되고 실행됩니다.

### 방법 B. 개발자 / Node.js 환경 — `npx` 원클릭 설치

1. 최초 1회 `~/.npmrc`에 사내 Azure Artifacts 스코프를 등록합니다(이미 등록된 경우 생략).
   ```ini
   @inbodyai:registry=https://pkgs.dev.azure.com/inbodyai-devops/_packaging/inbodyai-devops/npm/registry/
   ```
2. 아래 명령으로 바로 설치합니다.
   ```bash
   npx @inbodyai/ai-desktop
   ```
3. 설치/키/게이트웨이 상태 점검 및 제거:
   ```bash
   npx @inbodyai/ai-desktop --check
   npx @inbodyai/ai-desktop --uninstall
   ```

### 방법 C. Windows 임직원 — PowerShell 1줄 설치 (Windows 빌드 업로드 후 사용)

1. 시작 메뉴에서 **PowerShell**을 실행합니다.
2. 아래 명령을 붙여넣고 `Enter`를 누릅니다(관리자 권한 불필요).
   ```powershell
   irm https://api.weareinbodyai.com/downloads/ai-desktop/install.ps1 | iex
   ```

> **참고 (미서명 사내 배포판 안내)**
> - **macOS**: 브라우저에서 `.dmg` 파일을 직접 내려받아 실행한 경우 *"확인되지 않은 개발자"* 안내가 표시될 수 있습니다. **시스템 설정 → 개인정보 보호 및 보안** 하단의 **그래도 열기**를 누르거나, 위 **방법 A / B**(터미널 설치)를 이용하시면 바로 실행됩니다.
> - **Windows**: Windows Defender SmartScreen 안내가 표시되면 **추가 정보 → 실행**을 선택하세요.

---

## 2. 최초 실행 및 초기 설정

앱을 처음 실행하면 단계별 설정 화면이 안내됩니다.

### 1단계. 마이크 권한 및 음성 확인
- **마이크 켜기**를 눌러 허용하면 기기 내 로컬 음성 인식이 활성화됩니다.
- 마이크 없이 타이핑만으로도 모든 기능을 사용할 수 있습니다(**음성 없이 계속** 선택 가능).

### 2단계. InBody AI 연결 (API 키)
- **이미 사내 Codex를 설치해 사용 중인 분**: `~/.codex/.env`의 `APIM_API_KEY`가 자동 감지됩니다. **InBody AI 유지** 또는 **이 Mac/PC의 APIM_API_KEY 사용**을 한 번만 누르면 즉시 연결됩니다.
- **처음 사용하시는 분**:
  1. [InBody AI 개발자 포털](https://developer.weareinbodyai.com)에 회사 계정으로 로그인합니다.
  2. 본인 부서/제품의 **APIM 구독 키(32자리 16진수)**를 복사합니다.
  3. 설정 화면의 **InBody AI 사용**을 누르고 키를 붙여넣으면 자동으로 검증되어 macOS 키체인 / Windows DPAPI에 암호화 저장됩니다.

### 3단계. macOS 화면·제어 권한 허용 (macOS 전용)
- **클릭 및 입력(손쉬운 사용)**과 **화면 보기(화면 기록)** 2가지 권한을 켜야 화면을 읽고 대신 클릭할 수 있습니다.
- 안내에 따라 하단 타일의 **InBody AI** 아이콘을 시스템 설정 목록으로 드래그하거나, 목록 아래 **`+`** 버튼을 눌러 `InBody AI`를 추가하세요.

---

## 3. 모델 선택 및 일일 호출량 안내

메뉴 바/트레이의 **InBody AI** → **설정(⚙) → 사용할 AI**에서 오늘 남은 호출량(`오늘 InBody AI 잔여 호출: OO / 200`)을 실시간으로 확인하고 모델을 바꿀 수 있습니다.

| 모델 | 일일 호출 가중치 | 권장 용도 |
| --- | --- | --- |
| **GPT-6.1 Terra** (기본 추천) | `0.5×` | 일상 화면 요약, 빠른 클릭·입력, 가성비 최고 |
| **GPT-6.2 Sol** | `1.0×` | 긴 문서 분석, 여러 단계가 이어지는 복합 업무 |
| **GPT-6.3 Astra** | `4.0×` | 고난도 추론, 복잡한 표·코드·보고서 분석 |
| **GPT-6 Sol** | `1.0×` | InBody 표준 모델 |
| **GPT-6 Luna** | `0.0×` (무제한) | 일일 할당량을 모두 사용한 뒤 대체 모델 |

---

## 4. 자주 쓰는 단축키 및 업무 활용 예시

- **열기 / 닫기 단축키**: macOS `⌃ Space` (`Control + Space`) / Windows `Ctrl + Space`
- **즉시 중지**: `Esc` 키 또는 바 오른쪽 **■** 버튼

### 바로 써볼 수 있는 요청 예시
- *"지금 열려 있는 엑셀/보고서에서 핵심 이상치 3가지만 요약해줘"*
- *"이 에러 메시지가 무슨 뜻이고 어떻게 해결하면 돼?"*
- *"화면의 설정 버튼이 어디 있는지 가리켜줘"* (클릭하지 않고 위치만 표시)
- *"PDF 내용 보고 오른쪽 웹 폼 항목 채워줘"*
- *"바탕화면 스크린샷들 폴더 하나 만들어서 정리해줘"* (이동 전 승인 팝업 표시)
- **AI 호출 없이 즉시 실행되는 로컬 명령**: *"아래로 스크롤"*, *"스크린샷 찍어줘"*, *"번호 보여줘"* → *"6번 클릭"*

---

## 5. 자주 묻는 질문 (FAQ)

**Q. 회사 기밀이나 내 목소리가 외부에 저장되나요?**
- 음성 인식(Whisper)은 전적으로 본인 PC 내부에서 실행되며 오디오 파일은 외부로 나가지 않습니다.
- AI 질의 시에는 화면 캡처와 요청 텍스트만 사내 게이트웨이(`api.weareinbodyai.com/codex/openai/v1`, `store: false`)로 전송됩니다.

**Q. `"InBody AI가 이 키를 허용하지 않았습니다"` 또는 `HTTP 403` 오류가 납니다.**
- AI 호출 API(`api.weareinbodyai.com/codex/openai/v1`)는 사내 네트워크(또는 사내 VPN)에서 접속해야 합니다. 재택/외부망에서는 VPN을 연결한 뒤 다시 시도해 주세요.
- [developer.weareinbodyai.com](https://developer.weareinbodyai.com)에서 키가 활성화 상태인지, 앞뒤 공백 없이 32자리 16진수 키를 복사했는지 확인하세요.

**Q. 일일 할당량이 초과되면 어떻게 되나요?**
- **설정 → 사용할 AI**에서 `GPT-6 Luna` (`0.0×`, 무제한 대체 모델)로 전환해 계속 사용할 수 있습니다.

**Q. 업데이트는 어떻게 받나요?**
- 사내 배포판은 외부 GitHub 자동 업데이트가 비활성화되어 있습니다. 새 버전 공지 시 설치 명령(`curl ...` 또는 `npx @inbodyai/ai-desktop`)을 다시 실행하면 기존 설정과 키를 유지한 채 최신 버전으로 덮어씌워집니다.

**Q. 문의처**
- 설치·권한·APIM 구독 키 관련 문의는 사내 **AX / AI 플랫폼 담당팀**으로 연락해 주세요.
