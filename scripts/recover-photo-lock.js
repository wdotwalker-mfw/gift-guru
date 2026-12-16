'use strict';

require('dotenv').config();

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const config = require('../config/database');

const {
  LOCK_PATH,
  verifyLockDirectory
} = require('../utils/photo-maintenance-lock');

const TOKEN_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function verifyStopped(pid) {
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 1 ||
    pid > 2147483647
  ) {
    throw new Error('Invalid lock owner PID');
  }

  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return;

    throw new Error(
      'Unable to confirm lock owner termination'
    );
  }

  throw new Error('Lock owner is still running');
}

async function recoverLock(apply = false) {
  if (!apply) {
    return inspectAndRecover(false);
  }

  await verifyLockDirectory();

  const guardPath = LOCK_PATH + '.recovery';
  let guard;

  try {
    guard = await fs.open(
      guardPath,
      constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
      0o600
    );
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error('Another recovery operation is active');
    }

    throw error;
  }

  try {
    await guard.writeFile(
      JSON.stringify({
        pid: process.pid,
        createdAt: new Date().toISOString()
      }) + '\n'
    );

    await guard.sync();

    return await inspectAndRecover(true);

  } finally {
    try {
      const original = await guard.stat();
      const current = await fs.lstat(guardPath);

      if (
        original.dev !== current.dev ||
        original.ino !== current.ino ||
        !current.isFile() ||
        current.isSymbolicLink() ||
        current.uid !== process.getuid() ||
        current.nlink !== 1 ||
        (current.mode & 0o777) !== 0o600
      ) {
        throw new Error('Recovery guard changed');
      }

      await fs.unlink(guardPath);

    } finally {
      await guard.close();
    }
  }
}

async function inspectAndRecover(apply = false) {
  if (
    process.env.NODE_ENV !== 'development' ||
    config.connection.host !== '127.0.0.1' ||
    config.connection.database !== 'gift_guru_dev'
  ) {
    throw new Error(
      'Recovery restricted to local development'
    );
  }

  await verifyLockDirectory();

  const handle = await fs.open(
    LOCK_PATH,
    constants.O_RDONLY |
    constants.O_NOFOLLOW |
    constants.O_NONBLOCK
  );

  try {
    const info = await handle.stat();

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

    const contents = await handle.readFile('utf8');
    const record = JSON.parse(contents);

    if (
      !record ||
      !['backend', 'cleanup'].includes(record.role) ||
      typeof record.token !== 'string' ||
      !TOKEN_PATTERN.test(record.token) ||
      typeof record.createdAt !== 'string' ||
      !Number.isFinite(Date.parse(record.createdAt))
    ) {
      throw new Error('Invalid maintenance lock record');
    }

    verifyStopped(record.pid);

    console.log('Lock role:', record.role);
    console.log('Lock owner PID:', record.pid);
    console.log('Lock owner status: STOPPED');

    if (!apply) {
      console.log('Recovery eligibility: VERIFIED');
      console.log('Mode: READ ONLY');
      console.log('Maintenance lock retained');

      return { recovered: false, eligible: true };
    }

    await verifyLockDirectory();

    const current = await fs.lstat(LOCK_PATH);

    if (
      current.dev !== info.dev ||
      current.ino !== info.ino ||
      current.size !== info.size ||
      current.mtimeMs !== info.mtimeMs ||
      current.ctimeMs !== info.ctimeMs ||
      current.nlink !== 1 ||
      current.uid !== process.getuid() ||
      (current.mode & 0o777) !== 0o600 ||
      !current.isFile() ||
      current.isSymbolicLink()
    ) {
      throw new Error('Maintenance lock changed');
    }

    verifyStopped(record.pid);

    await fs.unlink(LOCK_PATH);

    console.log('Maintenance lock recovered');

    return { recovered: true, eligible: true };

  } finally {
    await handle.close();
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);

  if (
    args.length > 1 ||
    (args.length === 1 && args[0] !== '--apply')
  ) {
    console.error('Invalid recovery arguments');
    process.exitCode = 1;
  } else {
    recoverLock(args[0] === '--apply').catch(error => {
      console.error(
        'Recovery refused:',
        error.code || error.message
      );

      process.exitCode = 1;
    });
  }
}

module.exports = { recoverLock };
