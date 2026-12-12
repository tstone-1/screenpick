// The release workflow pipes the draft's latest.json here before publication.
// Tauri checks a bundle-specific alias first, then the generic platform key.
import { readFileSync } from "node:fs";

import { join } from "node:path";

try {
  const manifest = JSON.parse(readFileSync(0, "utf8"));
  const [tag, repository, directory] = process.argv.slice(2);
  const assets = new Set(readFileSync(join(directory, "assets.txt"), "utf8").split(/\r?\n/));
  if (!tag?.startsWith("v") || manifest.version !== tag.slice(1)) {
    throw new Error("latest.json does not match the release tag");
  }
  const platforms = manifest.platforms;

  function signedEntry(key, suffix) {
    const entry = platforms?.[key];
    if (
      typeof entry?.url !== "string" ||
      !entry.url.endsWith(suffix) ||
      typeof entry.signature !== "string" ||
      !entry.signature.trim()
    ) {
      throw new Error(`expected a signed ${suffix} entry for ${key}`);
    }
    const name = entry.url.split("/").at(-1);
    const signature = name + ".sig";
    if (
      !/^[A-Za-z0-9._-]+$/.test(name) ||
      entry.url !== "https://github.com/" + repository + "/releases/download/" + tag + "/" + name ||
      !assets.has(name) ||
      !assets.has(signature) ||
      entry.signature.trim() !== readFileSync(join(directory, signature), "utf8").trim()
    ) {
      throw new Error("URL or signature does not match the release assets for " + key);
    }
    return entry;
  }

  function requireSameArtifact(key, expected) {
    const entry = platforms[key];
    if (entry?.url !== expected.url || entry.signature !== expected.signature) {
      throw new Error(`updater entry ${key} must name the same URL and signature as its platform`);
    }
  }

  for (const [arch, suffix] of [
    ["x86_64", "_x64-setup.exe"],
    ["aarch64", "_arm64-setup.exe"],
  ]) {
    const key = `windows-${arch}`;
    const entry = signedEntry(key, suffix);
    requireSameArtifact(`${key}-nsis`, entry);
    if (Object.hasOwn(platforms, `${key}-msi`)) {
      throw new Error(`unexpected MSI entry for ${key}`);
    }
  }

  const universal = signedEntry("darwin-aarch64", ".app.tar.gz");
  requireSameArtifact("darwin-x86_64", universal);
  for (const arch of ["x86_64", "aarch64"]) {
    const key = `darwin-${arch}-app`;
    if (Object.hasOwn(platforms, key)) requireSameArtifact(key, universal);
  }
  console.log(`Verified updater manifest for ${tag}.`);
} catch (error) {
  console.error(`[ERROR] ${error.message}`);
  process.exitCode = 1;
}
