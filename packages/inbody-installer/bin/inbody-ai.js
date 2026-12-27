#!/usr/bin/env node
// One-command corporate installer CLI for InBody AI Desktop (`npx @inbodyai/ai-desktop`).
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const pkg = require("../package.json");
const {
  PRODUCT_NAME,
  PORTAL_URL,
  DEFAULT_BASE_URL,
  targetKey,
  isInBodyDownloadUrl,
  verifyChecksum,
  selectArtifact,
  fetchManifest,
  downloadFile,
  installMacArtifact,
  installWindowsArtifact,
  readExistingApimKey,
  saveApimKeyToCodexEnv,
  validateApimKey,
  findInstalledApp,
} = require("../lib/installer");
const { acquireEntraToken } = require("../lib/entra-auth");

function parseArgs(argv) {
  const opts = {
    baseUrl: process.env.INBODY_AI_DOWNLOAD_URL || "",
    from: "",
    file: "",
    sha256: "",
    format: "",
    installDir: "",
    launch: true,
    skipKey: false,
    keyFromEnv: false,
    silent: false,
    dryRun: false,
    check: false,
    uninstall: false,
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw Error(`옵션 값이 필요합니다: ${arg}`);
      return argv[++i];
    };
    if (arg === "--base-url") opts.baseUrl = next();
    else if (arg === "--from") opts.from = next();
    else if (arg === "--file") opts.file = next();
    else if (arg === "--sha256") opts.sha256 = next();
    else if (arg === "--format") opts.format = next();
    else if (arg === "--install-dir") opts.installDir = next();
    else if (arg === "--no-launch") opts.launch = false;
    else if (arg === "--skip-key") opts.skipKey = true;
    else if (arg === "--key-from-env") opts.keyFromEnv = true;
    else if (arg === "--silent") opts.silent = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--check") opts.check = true;
    else if (arg === "--uninstall") opts.uninstall = true;
    else if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "-v" || arg === "--version") opts.version = true;
    else throw Error(`알 수 없는 옵션입니다: ${arg}`);
  }
  return opts;
}

function printHelp() {
  console.log(`${PRODUCT_NAME} Desktop 원클릭 설치 도구 (v${pkg.version})

사용법:
  npx @inbodyai/ai-desktop [옵션]

주요 옵션:
  --base-url <url>      사내 배포 서버 기본 URL (기본: INBODY_AI_DOWNLOAD_URL)
  --from <dir>          로컬 배포 디렉터리(manifest.json 포함)에서 설치
  --file <path>         로컬 .zip / .dmg / Setup.exe 파일로 직접 설치
  --sha256 <hex>        --file 사용 시 SHA-256 해시 검증
  --install-dir <dir>   macOS 설치 경로 지정 (기본: /Applications 또는 ~/Applications)
  --no-launch           설치 후 앱 자동 실행 안 함
  --skip-key            APIM_API_KEY 설정 단계 건너뛰기
  --key-from-env        환경 변수 APIM_API_KEY를 ~/.codex/.env에 저장
  --check               현재 설치 상태 및 APIM 키 연동 상태 점검
  --uninstall           설치된 ${PRODUCT_NAME} 제거
  --dry-run             실제 설치 없이 대상 플랫폼과 패키지 정보만 확인
  -v, --version         설치 도구 버전 출력
  -h, --help            도움말 출력
`);
}

function promptHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(question);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    let value = "";
    const onData = (chunk) => {
      const str = chunk.toString("utf8");
      for (const ch of str) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          return resolve(value.trim());
        }
        if (ch === "\u0003") {
          stdin.setRawMode(Boolean(wasRaw));
          stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length) value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function runCheck() {
  const key = targetKey();
  const appPath = findInstalledApp();
  const apim = readExistingApimKey();
  console.log(`플랫폼: ${key}`);
  console.log(`설치 상태: ${appPath ? `설치됨 (${appPath})` : "미설치"}`);
  console.log(
    `APIM 키: ${apim.key ? `감지됨 (${apim.source})` : `미설정 (${PORTAL_URL} 에서 발급)`}`,
  );
  if (apim.key) {
    try {
      await validateApimKey(apim.key);
      console.log("게이트웨이 연결: 정상 (api.weareinbodyai.com)");
    } catch (error) {
      console.log(`게이트웨이 연결: 확인 필요 (${error.message})`);
    }
  }
}

function runUninstall() {
  const installed = findInstalledApp();
  if (!installed) {
    console.log(`설치된 ${PRODUCT_NAME} 앱을 찾지 못했습니다.`);
    return;
  }
  if (process.platform === "darwin") {
    fs.rmSync(installed, { recursive: true, force: true });
    console.log(`제거 완료: ${installed}`);
    return;
  }
  if (process.platform === "win32") {
    const uninstaller = path.join(
      path.dirname(installed),
      `Uninstall ${PRODUCT_NAME}.exe`,
    );
    if (!fs.existsSync(uninstaller)) {
      throw Error(`제거 프로그램을 찾을 수 없습니다: ${uninstaller}`);
    }
    execFileSync(uninstaller, [], { stdio: "inherit" });
    return;
  }
  throw Error(
    `현재 OS(${process.platform})에서는 자동 제거를 지원하지 않습니다.`,
  );
}

async function configureKeyIfNeeded(opts) {
  if (opts.skipKey) return;
  const existing = readExistingApimKey();
  if (opts.keyFromEnv && process.env.APIM_API_KEY) {
    const saved = saveApimKeyToCodexEnv(process.env.APIM_API_KEY);
    console.log(`✓ APIM_API_KEY를 ${saved} (mode 600)에 저장했습니다.`);
    return;
  }
  if (existing.key) {
    if (existing.source === "env") {
      // Persist for macOS Finder/Spotlight GUI launches that don't inherit shell env.
      const saved = saveApimKeyToCodexEnv(existing.key);
      console.log(
        `✓ 기존 APIM_API_KEY 감지됨 — GUI 앱 자동 인식을 위해 ${saved}에 동기화했습니다.`,
      );
    } else {
      console.log(
        `✓ 기존 InBody APIM 키 감지됨 (${existing.source}) — 앱 실행 시 바로 연결됩니다.`,
      );
    }
    return;
  }
  if (!process.stdin.isTTY) {
    console.log(
      `ℹ APIM 키가 아직 설정되지 않았습니다. 앱 실행 후 ${PORTAL_URL}에서 발급받은 키를 붙여넣으세요.`,
    );
    return;
  }
  console.log(`\nInBody AI 개발자 포털: ${PORTAL_URL}`);
  const entered = await promptHidden(
    "InBody APIM 구독 키를 붙여넣으세요 (입력 숨김, 나중에 입력하려면 Enter): ",
  );
  if (!entered) {
    console.log("키 설정을 건너뛰었습니다. 앱 실행 후 설정할 수 있습니다.");
    return;
  }
  try {
    await validateApimKey(entered);
    const saved = saveApimKeyToCodexEnv(entered);
    console.log(`✓ APIM 키 검증 완료 및 ${saved} (mode 600) 저장 완료.`);
  } catch (error) {
    console.warn(`⚠ APIM 키 확인 실패: ${error.message}`);
    console.warn("앱 실행 후 설정 화면에서 다시 입력할 수 있습니다.");
  }
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) return printHelp();
  if (opts.version) return console.log(pkg.version);
  if (opts.check) return runCheck();
  if (opts.uninstall) return runUninstall();

  const key = targetKey();
  console.log(`\n${PRODUCT_NAME} Desktop 설치를 시작합니다 (${key})`);

  let artifactPath = "";
  let tempDir = "";
  try {
    if (opts.file) {
      artifactPath = path.resolve(opts.file);
      if (!fs.existsSync(artifactPath))
        throw Error(`설치 파일을 찾을 수 없습니다: ${artifactPath}`);
      if (opts.sha256) {
        verifyChecksum(artifactPath, opts.sha256);
        console.log("✓ SHA-256 무결성 검증 통과");
      }
    } else {
      const baseUrl = opts.baseUrl || DEFAULT_BASE_URL;
      let accessToken = "";
      if (!opts.from && isInBodyDownloadUrl(baseUrl)) {
        accessToken = (process.env.INBODY_INSTALLER_TOKEN || "").trim();
        delete process.env.INBODY_INSTALLER_TOKEN;
        if (!accessToken) {
          console.log(
            "브라우저에서 InBody 회사 계정(Microsoft 365)으로 로그인하세요...",
          );
          accessToken = await acquireEntraToken({
            onPrompt: (url) => {
              if (!process.stdout.isTTY) console.log("로그인 URL:", url);
            },
          });
          console.log("✓ InBody 사내 인증 완료");
        }
      }
      const manifest = await fetchManifest({
        from: opts.from,
        baseUrl,
        accessToken,
      });
      const artifact = selectArtifact(manifest, key, opts.format);
      console.log(
        `대상 버전: ${manifest.version || pkg.version} (${artifact.file})`,
      );
      if (opts.dryRun) {
        console.log(
          JSON.stringify(
            {
              target: key,
              version: manifest.version,
              artifact,
              source: opts.from || baseUrl,
            },
            null,
            2,
          ),
        );
        return;
      }
      if (opts.from) {
        artifactPath = path.join(path.resolve(opts.from), artifact.file);
        if (!fs.existsSync(artifactPath))
          throw Error(`아티팩트 파일을 찾을 수 없습니다: ${artifactPath}`);
      } else {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "inbody-ai-dl-"));
        artifactPath = path.join(tempDir, artifact.file);
        const url = new URL(
          artifact.file,
          baseUrl.endsWith("/") ? baseUrl : baseUrl + "/",
        ).href;
        let lastPct = -1;
        await downloadFile(url, artifactPath, {
          accessToken,
          onProgress: (done, total) => {
            if (!total || !process.stdout.isTTY) return;
            const pct = Math.min(100, Math.floor((done / total) * 100));
            if (pct !== lastPct && pct % 10 === 0) {
              lastPct = pct;
              process.stdout.write(`\r다운로드 중... ${pct}%`);
            }
          },
        });
        if (process.stdout.isTTY)
          process.stdout.write("\r다운로드 완료!     \n");
      }
      accessToken = "";
      if (artifact.sha256) {
        verifyChecksum(artifactPath, artifact.sha256);
        console.log("✓ SHA-256 무결성 검증 통과");
      }
    }

    if (opts.dryRun) {
      console.log(JSON.stringify({ target: key, file: artifactPath }, null, 2));
      return;
    }

    await configureKeyIfNeeded(opts);

    let installed;
    if (process.platform === "darwin") {
      installed = installMacArtifact(artifactPath, {
        installDir: opts.installDir,
        launch: opts.launch,
      });
    } else if (process.platform === "win32") {
      installed = installWindowsArtifact(artifactPath, {
        silent: opts.silent,
      });
    } else {
      throw Error(
        `자동 설치는 macOS 및 Windows를 지원합니다. 다운로드된 파일: ${artifactPath}`,
      );
    }

    console.log(`\n✓ ${PRODUCT_NAME} 설치 완료: ${installed}`);
    if (!opts.launch) {
      console.log("설치된 앱을 실행해 초기 설정을 마무리하세요.");
    }
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`\n설치 오류: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, main };
