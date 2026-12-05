// The release workflow pipes the draft's latest.json here before publication.
// Tauri checks a bundle-specific alias first, then the generic platform key.
import { readFileSync } from "node:fs";

try {
  const manifest = JSON.parse(readFileSync(0, "utf8"));
  const tag = process.argv[2];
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
