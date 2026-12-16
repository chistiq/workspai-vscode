import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const ASSISTANT_RECORD_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export async function readAssistantRecord(file: string, limit = 64 * 1024): Promise<unknown> {
  const handle = await fs
    .open(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }
      return undefined;
    });
  if (!handle) {
    return undefined;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) {
      throw new Error('Assistant record exceeds its storage boundary.');
    }
    const bytes = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead > limit) {
      throw new Error('Assistant record exceeds its storage boundary.');
    }
    return JSON.parse(bytes.toString('utf8', 0, bytesRead)) as unknown;
  } finally {
    await handle.close();
  }
}

export async function writeAssistantRecord(file: string, value: unknown): Promise<void> {
  const folder = path.dirname(file);
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const temporary = path.join(folder, `.write-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export function assistantObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function assistantRelativePath(root: string, file: string): string | undefined {
  const relative = path.relative(root, file);
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
    ? undefined
    : relative;
}

export async function assistantDirectoryIdentity(directory: string) {
  const realPath = await fs.realpath(directory);
  const stat = await fs.stat(realPath);
  if (!stat.isDirectory()) {
    throw new Error('Select an existing project directory.');
  }
  return { realPath, dev: stat.dev, ino: stat.ino };
}

export async function canonicalAssistantDestination(destination: string): Promise<string> {
  try {
    return await fs.realpath(destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    return path.join(
      await canonicalAssistantDestination(path.dirname(destination)),
      path.basename(destination)
    );
  }
}
