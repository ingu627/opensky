// Build the InBody corporate Opensky package with an isolated app ID,
// pre-wired InBody AI defaults, and upstream GitHub auto-updates disabled.
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const asar = require("@electron/asar");

const root = path.join(__dirname, "..");

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const read = fs.readSync(fd, buf, 0, buf.length, null);
      if (!read) break;
      hash.update(read === buf.length ? buf : buf.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function classifyArtifact(name) {
  let match = /^InBody-AI-.+-mac-(arm64|x64)\.(zip|dmg)$/i.exec(name);
  if (match)
    return {
      target: `darwin-${match[1].toLowerCase()}`,
      kind: match[2].toLowerCase(),
    };
  match = /^InBody-AI-.+-win-(x64|arm64)-Setup\.exe$/i.exec(name);
  if (match) return { target: `win32-${match[1].toLowerCase()}`, kind: "exe" };
  match = /^InBody-AI-.+-win-(x64|arm64)\.zip$/i.exec(name);
  if (match) return { target: `win32-${match[1].toLowerCase()}`, kind: "zip" };
  match = /^InBody-AI-.+-linux-(x64)\.(AppImage|tar\.gz)$/i.exec(name);
  if (match)
    return {
      target: `linux-${match[1].toLowerCase()}`,
      kind: match[2].toLowerCase(),
    };
  return null;
}

function writeReleaseManifest(outputDir, config, version) {
  if (!fs.existsSync(outputDir)) return null;
  const artifacts = {};
  const checksumLines = [];
  for (const name of fs.readdirSync(outputDir).sort()) {
    const parsed = classifyArtifact(name);
    if (!parsed) continue;
    const full = path.join(outputDir, name);
    const stat = fs.statSync(full);
    if (!stat.isFile()) continue;
    const sha256 = sha256File(full);
    artifacts[parsed.target] ??= {};
    artifacts[parsed.target][parsed.kind] = {
      file: name,
      sha256,
      size: stat.size,
    };
    checksumLines.push(`${sha256}  ${name}`);
  }
  if (!checksumLines.length) return null;
  const manifest = {
    product: config.productName || "InBody AI",
    appId: config.appId,
    version,
    generatedAt: new Date().toISOString(),
    artifacts,
  };
  fs.writeFileSync(
    path.join(outputDir, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  fs.writeFileSync(
    path.join(outputDir, "SHA256SUMS.txt"),
    checksumLines.join("\n") + "\n",
  );
  return manifest;
}

function packInstallerTarball(outputDir) {
  const installerDir = path.join(root, "packages/inbody-installer");
  if (!fs.existsSync(path.join(installerDir, "package.json"))) return "";
  fs.mkdirSync(outputDir, { recursive: true });
  // Node.js 20.12+/24 rejects spawning .cmd files directly on Windows (EINVAL).
  // Invoke npm-cli.js through the active Node executable to stay shell-free.
  const npmCliCandidates = [
    process.env.npm_execpath,
    path.join(
      path.dirname(process.execPath),
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    ),
  ].filter((candidate) => candidate && fs.existsSync(candidate));
  const result = npmCliCandidates.length
    ? spawnSync(
        process.execPath,
        [npmCliCandidates[0], "pack", "--pack-destination", outputDir],
        {
          cwd: installerDir,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "inherit"],
        },
      )
    : spawnSync("npm", ["pack", "--pack-destination", outputDir], {
        cwd: installerDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
      });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw Error(
      `npm pack for @inbodyai/ai-desktop exited with ${result.status}.`,
    );
  const tarball = result.stdout.trim().split(/\r?\n/).at(-1);
  return tarball ? path.join(outputDir, tarball) : "";
}

function mergeBuildConfig(baseBuild, overrides) {
  const merged = {
    ...baseBuild,
    ...overrides,
    mac: {
      ...baseBuild.mac,
      ...overrides.mac,
      extendInfo: {
        ...baseBuild.mac?.extendInfo,
        ...overrides.mac?.extendInfo,
      },
    },
    dmg: {
      ...baseBuild.dmg,
      ...overrides.dmg,
    },
    win: {
      ...baseBuild.win,
      ...overrides.win,
    },
    linux: {
      ...baseBuild.linux,
      ...overrides.linux,
    },
    nsis: {
      ...baseBuild.nsis,
      ...overrides.nsis,
    },
    directories: {
      ...baseBuild.directories,
      ...overrides.directories,
    },
    extraMetadata: {
      ...baseBuild.extraMetadata,
      ...overrides.extraMetadata,
    },
  };
  if (overrides.publish === null) delete merged.publish;
  return merged;
}

function buildConfig() {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  const overrides = JSON.parse(
    fs.readFileSync(path.join(root, "packaging/inbody/config.json"), "utf8"),
  );
  return mergeBuildConfig(pkg.build, overrides);
}

function verifyCorporatePackage(
  outputDir,
  config,
  platform = process.platform,
) {
  const expected = config.extraMetadata?.openskyCorporate;
  if (!expected || expected.provider !== "inbody")
    throw Error("Missing InBody corporate metadata in build config.");
  const entries = fs.existsSync(outputDir) ? fs.readdirSync(outputDir) : [];
  let resources;
  if (platform === "darwin") {
    const unpacked = entries.find((name) => /^mac(?:-|$)/.test(name));
    if (!unpacked) return;
    const appBundle = fs
      .readdirSync(path.join(outputDir, unpacked))
      .find((name) => name.endsWith(".app"));
    if (!appBundle) throw Error("Missing macOS .app bundle in " + unpacked);
    const contents = path.join(outputDir, unpacked, appBundle, "Contents");
    const plist = fs.readFileSync(path.join(contents, "Info.plist"), "utf8");
    if (!plist.includes(`<string>${config.appId}</string>`))
      throw Error("Packaged Info.plist does not match appId " + config.appId);
    const displayName = config.mac?.extendInfo?.CFBundleDisplayName;
    if (displayName && !plist.includes(`<string>${displayName}</string>`))
      throw Error(
        "Packaged Info.plist does not match CFBundleDisplayName " + displayName,
      );
    resources = path.join(contents, "Resources");
    if (!fs.existsSync(path.join(resources, "icon.icns")))
      throw Error("Packaged macOS bundle is missing icon.icns.");
  } else if (platform === "win32") {
    const unpacked = entries.find((name) =>
      /^win(?:-|$).*unpacked$/.test(name),
    );
    if (!unpacked) return;
    resources = path.join(outputDir, unpacked, "resources");
  } else {
    const unpacked = entries.find((name) =>
      /^linux(?:-|$).*unpacked$/.test(name),
    );
    if (!unpacked) return;
    resources = path.join(outputDir, unpacked, "resources");
  }
  const archive = path.join(resources, "app.asar");
  const packaged = JSON.parse(
    asar.extractFile(archive, "package.json", false).toString("utf8"),
  );
  if (
    packaged.openskyCorporate?.provider !== "inbody" ||
    packaged.openskyCorporate?.disablePublicUpdates !== true
  )
    throw Error("Packaged app.asar is missing InBody corporate settings.");
  const asarEntries = new Set(
    asar.listPackage(archive).map((entry) => entry.replaceAll("\\", "/")),
  );
  for (const required of [
    "/assets/inbody/icon.svg",
    "/assets/inbody/icon.png",
    "/assets/inbody/tray.png",
    "/assets/inbody/wordmark.svg",
  ]) {
    if (!asarEntries.has(required))
      throw Error("Packaged app.asar is missing InBody asset: " + required);
  }
  return { archive, resources, packaged };
}

function runNode(scriptPath, args = [], extraEnv = null) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: root,
    stdio: "inherit",
    ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}),
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw Error(`${path.basename(scriptPath)} exited with ${result.status}.`);
}

// On Windows, electron-builder's nsis@1.2.1 invokes makensis.cmd through
// cmd.exe, which breaks quoted arguments containing spaces ("InBody AI").
// Resolve the pinned NSIS 3.12 windows/ directory so electron-builder runs
// windows/Bin/makensis.exe directly without cmd.exe.
async function resolveWindowsNsisEnv(config) {
  if (
    process.platform !== "win32" ||
    process.env.ELECTRON_BUILDER_NSIS_DIR ||
    !config.toolsets?.nsis ||
    config.toolsets.nsis === "0.0.0"
  ) {
    return null;
  }
  try {
    const {
      getNsisPluginsPath,
    } = require("app-builder-lib/out/toolsets/windows");
    const pluginsDir = await getNsisPluginsPath(config.toolsets.nsis);
    const winDir = path.dirname(pluginsDir);
    if (fs.existsSync(path.join(winDir, "Bin", "makensis.exe"))) {
      return {
        ELECTRON_BUILDER_NSIS_DIR: winDir,
        ELECTRON_BUILDER_NSIS_RESOURCES_DIR: winDir,
      };
    }
  } catch {
    // Fall back to electron-builder's default toolset resolution.
  }
  return null;
}

async function main(argv = process.argv.slice(2)) {
  const skipServers = argv.includes("--skip-servers");
  const installerOnly = argv.includes("--installer-only");
  const builderArgs = argv.filter(
    (arg) => arg !== "--skip-servers" && arg !== "--installer-only",
  );
  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  const config = buildConfig();
  const outputDir = path.join(root, config.directories.output);

  if (installerOnly) {
    const manifest = writeReleaseManifest(outputDir, config, pkg.version);
    const tgz = packInstallerTarball(outputDir);
    if (manifest) console.log("Updated manifest.json and SHA256SUMS.txt");
    if (tgz) console.log("Packed npx installer tarball:", tgz);
    return;
  }

  if (!skipServers) {
    for (const script of [
      "scripts/whisper.js",
      "scripts/llama.js",
      "scripts/windows-helper.js",
    ])
      runNode(path.join(root, script));
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-inbody-"));
  const tempConfig = path.join(tempDir, "electron-builder.json");
  try {
    fs.writeFileSync(tempConfig, JSON.stringify(config, null, 2));
    const cli = require.resolve("electron-builder/cli");
    const nsisEnv = await resolveWindowsNsisEnv(config);
    runNode(
      cli,
      ["--config", tempConfig, "--publish", "never", ...builderArgs],
      nsisEnv,
    );
    const verified = verifyCorporatePackage(outputDir, config);
    if (verified)
      console.log(
        "Verified InBody corporate package:",
        config.appId,
        "at",
        verified.archive,
      );
    const manifest = writeReleaseManifest(outputDir, config, pkg.version);
    if (manifest)
      console.log("Generated release manifest & SHA256SUMS.txt in", outputDir);
    if (!builderArgs.includes("--dir")) {
      const tgz = packInstallerTarball(outputDir);
      if (tgz) console.log("Packed npx installer tarball:", tgz);
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

module.exports = {
  mergeBuildConfig,
  buildConfig,
  verifyCorporatePackage,
  classifyArtifact,
  writeReleaseManifest,
  packInstallerTarball,
};
if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
