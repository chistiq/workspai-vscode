#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runVSCE } from './vsce-package-runner.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionPackage = JSON.parse(
  fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8')
);
const receiptPath = path.join(repositoryRoot, '.workspai-cli-local.json');
const args = process.argv.slice(2);
const releaseOnly = args.includes('--release-only');
const localOnly = args.includes('--local-only');
const allPublishers = args.includes('--all-publishers');
const explicitPublisherProfile = args.includes('--publisher-profile');
const publisherProfilesPath = path.join(repositoryRoot, 'releases', 'publisher-profiles.v1.json');
const publisherProfilesDocument = JSON.parse(fs.readFileSync(publisherProfilesPath, 'utf8'));
const publisherProfiles = publisherProfilesDocument.profiles;

if (
  publisherProfilesDocument.schemaVersion !== 'workspai-vscode-marketplace-publisher-profiles.v1' ||
  !publisherProfiles ||
  typeof publisherProfiles !== 'object'
) {
  throw new Error('Marketplace publisher profile configuration is invalid.');
}

function publisherProfileArgument() {
  const index = args.indexOf('--publisher-profile');
  return index >= 0 ? (args[index + 1] ?? '') : publisherProfilesDocument.defaultProfileId;
}

const defaultPublisherProfile = publisherProfiles[publisherProfilesDocument.defaultProfileId];
const selectedPublisherProfileId = publisherProfileArgument();
const selectedPublisherProfile = publisherProfiles[selectedPublisherProfileId];

if (!defaultPublisherProfile || !selectedPublisherProfile) {
  throw new Error(
    `Unknown Marketplace publisher profile: ${selectedPublisherProfileId || '(empty)'}.`
  );
}

if (allPublishers && explicitPublisherProfile) {
  throw new Error('Choose either --all-publishers or --publisher-profile, not both.');
}
if (allPublishers && (!releaseOnly || localOnly)) {
  throw new Error('--all-publishers requires --release-only.');
}

for (const [profileId, profile] of Object.entries(publisherProfiles)) {
  const expectedMarketplaceId = `${profile.publisher}.${profile.name}`;
  if (
    !/^[a-z0-9][a-z0-9-]*$/.test(profile.publisher) ||
    !/^[a-z0-9][a-z0-9-]*$/.test(profile.name) ||
    profile.marketplaceId !== expectedMarketplaceId ||
    !/^[a-z0-9][a-z0-9-]*$/.test(profile.artifactPrefix) ||
    typeof profile.publisherDisplayName !== 'string' ||
    profile.publisherDisplayName.trim().length === 0 ||
    typeof profile.displayName !== 'string' ||
    profile.displayName.trim().length === 0
  ) {
    throw new Error(`Marketplace publisher profile is invalid: ${profileId}.`);
  }
}

const displayNames = Object.values(publisherProfiles).map((profile) => profile.displayName);
if (new Set(displayNames).size !== displayNames.length) {
  throw new Error('Marketplace publisher profiles must use unique display names.');
}

if (
  extensionPackage.publisher !== defaultPublisherProfile.publisher ||
  extensionPackage.name !== defaultPublisherProfile.name ||
  extensionPackage.displayName !== defaultPublisherProfile.displayName
) {
  throw new Error('The canonical package.json identity drifted from its publisher profile.');
}

if (releaseOnly && localOnly) {
  throw new Error('Choose either --release-only or --local-only, not both.');
}

function cliArgument() {
  const index = args.indexOf('--cli');
  return index >= 0 ? (args[index + 1] ?? '') : '';
}

function withPublisherProfile(profile, action) {
  const packageJsonPath = path.join(repositoryRoot, 'package.json');
  const readmePath = path.join(repositoryRoot, 'README.md');
  const originalPackageJson = fs.readFileSync(packageJsonPath);
  const originalReadme = fs.readFileSync(readmePath);
  const currentPackageJson = JSON.parse(originalPackageJson.toString('utf8'));
  if (
    `${currentPackageJson.publisher}.${currentPackageJson.name}` !==
    defaultPublisherProfile.marketplaceId
  ) {
    throw new Error(
      'Refusing to apply a secondary publisher profile over a non-canonical manifest.'
    );
  }

  const sourceReadme = originalReadme.toString('utf8');
  const sourceTitle = '# Workspai — AI Coding Agent & Workspace Intelligence for VS Code';
  const profileTitle = `# ${profile.displayName} for VS Code`;
  const sourcePublisherLinks =
    '[**Install from Chistiq**](https://marketplace.visualstudio.com/items?itemName=chistiq.workspai-vscode) · ' +
    '[RapidKit listing](https://marketplace.visualstudio.com/items?itemName=rapidkit.rapidkit-vscode)';
  const profilePublisherLink =
    `[**Install from ${profile.publisherDisplayName}**]` +
    `(https://marketplace.visualstudio.com/items?itemName=${profile.marketplaceId})`;
  if (!sourceReadme.includes(sourceTitle) || !sourceReadme.includes(sourcePublisherLinks)) {
    throw new Error('Could not find the canonical title and Marketplace links in README.md.');
  }
  const variantReadme = Object.values(publisherProfiles).reduce(
    (readme, candidate) => readme.replaceAll(candidate.marketplaceId, profile.marketplaceId),
    sourceReadme
      .replace(sourceTitle, profileTitle)
      .replace(sourcePublisherLinks, profilePublisherLink)
  );
  if (
    !variantReadme.includes(`itemName=${profile.marketplaceId}`) ||
    Object.values(publisherProfiles).some(
      (candidate) =>
        candidate.marketplaceId !== profile.marketplaceId &&
        variantReadme.includes(candidate.marketplaceId)
    )
  ) {
    throw new Error('Could not rewrite the canonical Marketplace links for the selected profile.');
  }

  const variantPackageJson = {
    ...currentPackageJson,
    publisher: profile.publisher,
    name: profile.name,
    displayName: profile.displayName,
  };
  let manifestMayNeedRestore = false;
  let readmeMayNeedRestore = false;
  try {
    manifestMayNeedRestore = true;
    fs.writeFileSync(packageJsonPath, `${JSON.stringify(variantPackageJson, null, 2)}\n`);
    readmeMayNeedRestore = true;
    fs.writeFileSync(readmePath, variantReadme);
    return action();
  } finally {
    if (readmeMayNeedRestore) {
      fs.writeFileSync(readmePath, originalReadme);
    }
    if (manifestMayNeedRestore) {
      fs.writeFileSync(packageJsonPath, originalPackageJson);
    }
  }
}

function runNode(scriptArgs, env = process.env) {
  const result = spawnSync(process.execPath, scriptArgs, {
    cwd: repositoryRoot,
    env,
    encoding: 'utf8',
    stdio: 'inherit',
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${scriptArgs.join(' ')} failed with exit code ${String(result.status)}.`);
  }
}

function listJsonFiles(root) {
  if (!fs.existsSync(root)) {
    return [];
  }
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      return listJsonFiles(absolutePath);
    }
    return entry.isFile() && entry.name.endsWith('.json') ? [absolutePath] : [];
  });
}

function snapshotContractMirrors() {
  const roots = [
    path.join(repositoryRoot, 'contracts'),
    path.join(repositoryRoot, 'src', 'contracts'),
  ];
  const files = new Map();
  for (const root of roots) {
    for (const filePath of listJsonFiles(root)) {
      files.set(filePath, fs.readFileSync(filePath));
    }
  }
  return { roots, files };
}

function restoreContractMirrors(snapshot) {
  for (const root of snapshot.roots) {
    for (const filePath of listJsonFiles(root)) {
      if (!snapshot.files.has(filePath)) {
        fs.rmSync(filePath, { force: true });
      }
    }
  }
  for (const [filePath, content] of snapshot.files) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }
}

function withPinnedReleaseContracts(action) {
  const snapshot = snapshotContractMirrors();
  try {
    runNode(['scripts/sync-import-stack-parity-snapshot.mjs', '--release-package']);
    action();
  } finally {
    restoreContractMirrors(snapshot);
  }
}

function packageArtifact({ channel, output, cliVersion, extensionId }) {
  const environment = {
    ...process.env,
    WORKSPAI_VSIX_CHANNEL: channel,
    ...(channel === 'local-candidate' ? { WORKSPAI_LOCAL_CLI_DISTRIBUTION: 'local-vsix' } : {}),
  };
  const status = runVSCE(['package', '--no-dependencies', '--out', output], {
    cwd: repositoryRoot,
    env: environment,
  });
  if (status !== 0) {
    throw new Error(`${channel} VSIX packaging failed with exit code ${String(status)}.`);
  }

  const inspectArgs = [
    'scripts/inspect-vsix-artifact.mjs',
    '--artifact',
    output,
    '--channel',
    channel,
    '--expected-extension-id',
    extensionId,
  ];
  if (cliVersion) {
    inspectArgs.push('--cli-version', cliVersion);
  }
  runNode(inspectArgs, environment);
  console.log(`Created ${channel} VSIX: ${output}`);
}

function moveDirectory(source, destination) {
  fs.rmSync(destination, { recursive: true, force: true });
  try {
    fs.renameSync(source, destination);
  } catch (error) {
    // Packaging may stash across filesystems (/home vs /tmp). rename(2)
    // cannot cross devices; copy+remove is the portable fallback.
    if (error && typeof error === 'object' && error.code === 'EXDEV') {
      fs.cpSync(source, destination, { recursive: true });
      fs.rmSync(source, { recursive: true, force: true });
      return;
    }
    throw error;
  }
}

function withoutEmbeddedCliRuntime(action) {
  const runtimeRoot = path.join(repositoryRoot, 'dist', 'workspai-runtime');
  const stashRoot = path.join(repositoryRoot, '.workspai-runtime-packaging-stash');
  const present = fs.existsSync(runtimeRoot);
  if (present) {
    moveDirectory(runtimeRoot, stashRoot);
  }
  try {
    action();
  } finally {
    if (present && fs.existsSync(stashRoot)) {
      fs.rmSync(runtimeRoot, { recursive: true, force: true });
      moveDirectory(stashRoot, runtimeRoot);
    }
  }
}

function restoreReleaseCliRuntime() {
  // vscode:prepublish strips the embedded runtime before vsce packs the
  // marketplace artifact. Rebuild from the current release pin so the first-run
  // smoke uses that version even if dist contained an older runtime.
  runNode(['scripts/build-bundled-cli-runtime.mjs', '--release']);
}

function packageRelease(profile = selectedPublisherProfile) {
  withPinnedReleaseContracts(() => {
    withoutEmbeddedCliRuntime(() => {
      packageArtifact({
        channel: 'release',
        output: `${profile.artifactPrefix}-${extensionPackage.version}.vsix`,
        extensionId: profile.marketplaceId,
      });
    });
  });
  restoreReleaseCliRuntime();
}

function packageLocal(profile = selectedPublisherProfile) {
  const syncArgs = ['scripts/sync-local-cli-candidate.mjs'];
  const requestedCli = cliArgument();
  if (requestedCli) {
    syncArgs.push('--cli', requestedCli);
  }
  runNode(syncArgs);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  const cliVersion = String(receipt.cliVersion ?? 'unknown');
  const safeCliVersion = cliVersion.replace(/[^0-9A-Za-z.-]+/g, '-');
  try {
    packageArtifact({
      channel: 'local-candidate',
      cliVersion,
      output: `${profile.artifactPrefix}-${extensionPackage.version}-local-cli-${safeCliVersion}.vsix`,
      extensionId: profile.marketplaceId,
    });
  } finally {
    // The packaged copy keeps its explicit local-vsix authorization. Restore
    // the ordinary development-host runtime so F5 and check:cli-local retain
    // their narrower authorization contract even when packaging fails.
    runNode(['scripts/build-bundled-cli-runtime.mjs']);
  }
}

function packageSelectedProfile() {
  withPublisherProfile(selectedPublisherProfile, () => {
    if (localOnly) {
      packageLocal();
    } else if (releaseOnly) {
      packageRelease();
    } else {
      const failures = [];
      try {
        packageRelease();
      } catch (error) {
        failures.push(error);
        console.error(
          `Release VSIX failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      try {
        packageLocal();
      } catch (error) {
        failures.push(error);
        console.error(
          `Local VSIX failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      if (failures.length > 0) {
        throw new AggregateError(failures, 'One or more VSIX variants failed to package.');
      }
    }
  });
}

if (allPublishers) {
  const failures = [];
  for (const profile of Object.values(publisherProfiles)) {
    try {
      withPublisherProfile(profile, () => packageRelease(profile));
    } catch (error) {
      failures.push(error);
      console.error(
        `${profile.marketplaceId} VSIX failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'One or more publisher VSIX artifacts failed to package.');
  }
} else {
  packageSelectedProfile();
}
