'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const { randomUUID } = require('node:crypto');
const storage = require('./photo-storage');

const LOCK_PATH = path.join(
  path.dirname(storage.STORAGE_DIR),
  '.photo-maintenance.lock'
);

async function verifyLockDirectory() {
  await storage.verifyStorage();

  const directory = path.dirname(LOCK_PATH);
  const info = await fs.lstat(directory);

  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid() ||
    (info.mode & 0o777) !== 0o700
  ) {
    throw new Error('Unsafe maintenance lock directory');
  }

  if (await fs.realpath(directory) !== directory) {
    throw new Error('Unexpected maintenance lock path');
  }
}

async function acquireLock(role) {
  if (role !== 'backend' && role !== 'cleanup') {
    throw new Error('Invalid maintenance lock role');
  }

  await verifyLockDirectory();

  const record = {
    role,
    pid: process.pid,
    token: randomUUID(),
    createdAt: new Date().toISOString()
  };

  let handle;

  try {
    handle = await fs.open(
      LOCK_PATH,
      constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
      0o600
    );
  } catch (error) {
    if (error.code === 'EEXIST') {
      const conflict = new Error(
        'Photo maintenance lock already exists'
      );

      conflict.code = 'PHOTO_LOCK_BUSY';
      throw conflict;
    }

    throw error;
  }

  try {
    await handle.writeFile(
      JSON.stringify(record) + '\n',
      'utf8'
    );

    await handle.sync();
  } finally {
    await handle.close();
  }

  let released = false;

  async function release() {
    if (released) return false;

    await verifyLockDirectory();

    const reader = await fs.open(
      LOCK_PATH,
      constants.O_RDONLY |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK
    );

    try {
      const info = await reader.stat();

      if (
        !info.isFile() ||
        info.uid !== process.getuid() ||
        (info.mode & 0o777) !== 0o600 ||
        info.nlink !== 1 ||
        info.size < 1 ||
        info.size > 4096
      ) {
        throw new Error('Unsafe maintenance lock');
      }

      const current = JSON.parse(
        await reader.readFile('utf8')
      );

      if (
        current.token !== record.token ||
        current.pid !== record.pid ||
        current.role !== record.role
      ) {
        throw new Error('Maintenance lock ownership changed');
      }

      const currentInfo = await fs.lstat(LOCK_PATH);

      if (
        currentInfo.dev !== info.dev ||
        currentInfo.ino !== info.ino
      ) {
        throw new Error('Maintenance lock file changed');
      }

      await fs.unlink(LOCK_PATH);

      released = true;
      return true;

    } finally {
      await reader.close();
    }
  }

  return { role, release };
}

module.exports = {
  acquireLock,
  verifyLockDirectory,
  LOCK_PATH
};
