#!/usr/bin/env node

/**
 * Đóng gói firmware rồi build APK release.
 *
 * Chạy: npm run build:android
 * APK được copy ra dist/app-release.apk cho dễ lấy.
 */

const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = process.cwd();
const androidDir = path.join(root, "android");
const gradlew = `"${path.join(androidDir, process.platform === "win32" ? "gradlew.bat" : "gradlew")}"`;

const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: "inherit" });

try {
  run("node scripts/build-firmware.js", root);
  if (!fs.existsSync(path.join(androidDir, "gradlew"))) {
    run("node node_modules/expo/bin/cli prebuild --platform android --no-install", root);
  }
  // The SDK 57 native/notification stack exhausts the generated 512 MB
  // Metaspace default during Kotlin classpath snapshots and Android lint.
  run(`${gradlew} assembleRelease "-Dorg.gradle.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=1536m" --max-workers=4`, androidDir);

  const apk = path.join(androidDir, "app", "build", "outputs", "apk", "release", "app-release.apk");
  const distDir = path.join(root, "dist");
  const distApk = path.join(distDir, "app-release.apk");
  fs.mkdirSync(distDir, { recursive: true });
  fs.copyFileSync(apk, distApk);
  const sha256 = require("crypto").createHash("sha256").update(fs.readFileSync(distApk)).digest("hex");
  fs.writeFileSync(`${distApk}.sha256`, `${sha256}  app-release.apk\n`);
  console.log(`\nAPK: ${distApk}`);
  console.log(`SHA-256: ${sha256}`);
  console.log("Review signing/version and publish this exact APK through the approved HTTPS download channel before sharing an install link.");
} catch {
  process.exit(1);
}
