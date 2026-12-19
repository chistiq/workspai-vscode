/**
 * Extension Constants
 * Centralized constants for the Workspai VS Code extension
 */

import * as vscode from 'vscode';

const DEFAULT_EXTENSION_ID = 'chistiq.workspai-vscode';
const DEFAULT_MARKETPLACE_URL =
  'https://marketplace.visualstudio.com/items?itemName=chistiq.workspai-vscode';
let currentExtensionId = DEFAULT_EXTENSION_ID;

export function configureCurrentExtensionIdentity(extensionId: string): void {
  const normalizedId = extensionId.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/.test(normalizedId)) {
    throw new Error('VS Code provided an invalid extension identifier.');
  }
  currentExtensionId = normalizedId;
}

export function getCurrentExtensionId(): string {
  return currentExtensionId;
}

export function getCurrentExtensionMarketplaceUrl(): string {
  if (currentExtensionId === DEFAULT_EXTENSION_ID) {
    return DEFAULT_MARKETPLACE_URL;
  }
  return `https://marketplace.visualstudio.com/items?itemName=${encodeURIComponent(currentExtensionId)}`;
}

/**
 * Get the current extension version dynamically from package.json
 */
export function getExtensionVersion(): string {
  const extension = vscode.extensions.getExtension(currentExtensionId);
  const version = extension?.packageJSON?.version;
  return typeof version === 'string' && version.trim() ? version.trim() : 'unknown';
}

/**
 * Extension metadata
 */
export const EXTENSION = {
  get ID(): string {
    return currentExtensionId;
  },
  NAME: 'Workspai',
  get PUBLISHER(): string {
    return currentExtensionId.split('.')[0] ?? 'chistiq';
  },
};

/**
 * Marker file signatures (aligned with rapidkit-npm package)
 */
export const MARKERS = {
  /** Unified signature for all workspace markers (npm + extension) */
  WORKSPACE_SIGNATURE: 'RAPIDKIT_WORKSPACE',
  /** Legacy VS Code-specific signature; still accepted for detection */
  WORKSPACE_SIGNATURE_LEGACY: 'RAPIDKIT_VSCODE_WORKSPACE',
  /** createdBy value when marker is written by npm package */
  CREATED_BY_NPM: 'rapidkit-npm',
  /** createdBy value when marker is written by extension */
  CREATED_BY_VSCODE: 'rapidkit-vscode',
} as const;

/**
 * URLs
 */
export const URLS = {
  DOCS: 'https://www.workspai.dev/learn',
  TROUBLESHOOTING: 'https://www.workspai.dev/learn/workspace-doctor',
  GITHUB: 'https://github.com/chistiq/workspai-vscode',
  get MARKETPLACE(): string {
    return getCurrentExtensionMarketplaceUrl();
  },
};
