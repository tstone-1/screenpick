// The release workflow pipes the draft's latest.json here before publication.
// Tauri checks a bundle-specific alias first, then the generic platform key.
import { readFileSync } from "node:fs";

import { join } from "node:path";

try {
  const manifest = JSON.parse(readFileSync(0, "utf8"));
  const [tag, repository, directory] = process.argv.slice(2);
  // One release asset per line: its name, a tab and its API address. Since v1.0
  // tauri-action names each payload in latest.json by that address, which holds
  // an id and no file name; the id stays the same when the draft is published.
  const assets = new Map(
    readFileSync(join(directory, "assets.txt"), "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.split("\t")),
  );
  const names = new Map([...assets].map(([name, url]) => [url, name]));
  const api = `https://api.github.com/repos/${repository}/releases/assets/`;
  if (!tag?.startsWith("v") || manifest.version !== tag.slice(1)) {
    throw new Error("latest.json does not match the release tag");
  }
  const platforms = manifest.platforms;

  function signedEntry(key, suffix) {
    const entry = platforms?.[key];
    const name = names.get(entry?.url);
    if (
      name === undefined ||
      !entry.url.startsWith(api) ||
      !name.endsWith(suffix) ||
      typeof entry.signature !== "string" ||
      !entry.signature.trim()
    ) {
      throw new Error(`expected a signed ${suffix} asset of this release for ${key}`);
    }
    const signature = name + ".sig";
    if (
      !/^[A-Za-z0-9._-]+$/.test(name) ||
      !assets.has(signature) ||
      entry.signature.trim() !== readFileSync(join(directory, signature), "utf8").trim()
    ) {
      throw new Error("signature does not match the release assets for " + key);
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
