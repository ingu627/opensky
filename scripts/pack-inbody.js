// Build the InBody corporate Opensky package with an isolated app ID,
// pre-wired InBody AI defaults, and upstream GitHub auto-updates disabled.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const asar = require("@electron/asar");

const root = path.join(__dirname, "..");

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

function runNode(scriptPath, args = []) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw Error(`${path.basename(scriptPath)} exited with ${result.status}.`);
}

function main(argv = process.argv.slice(2)) {
  const skipServers = argv.includes("--skip-servers");
  const builderArgs = argv.filter((arg) => arg !== "--skip-servers");
  if (!skipServers) {
    for (const script of [
      "scripts/whisper.js",
      "scripts/llama.js",
      "scripts/windows-helper.js",
    ])
      runNode(path.join(root, script));
  }

  const config = buildConfig();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "opensky-inbody-"));
  const tempConfig = path.join(tempDir, "electron-builder.json");
  try {
    fs.writeFileSync(tempConfig, JSON.stringify(config, null, 2));
    const cli = require.resolve("electron-builder/cli");
    runNode(cli, [
      "--config",
      tempConfig,
      "--publish",
      "never",
      ...builderArgs,
    ]);
    const outputDir = path.join(root, config.directories.output);
    const verified = verifyCorporatePackage(outputDir, config);
    if (verified)
      console.log(
        "Verified InBody corporate package:",
        config.appId,
        "at",
        verified.archive,
      );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

module.exports = { mergeBuildConfig, buildConfig, verifyCorporatePackage };
if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
