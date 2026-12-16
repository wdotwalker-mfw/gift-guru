'use strict';

require('dotenv').config();

const fs = require('node:fs/promises');
const path = require('node:path');
const mysql = require('mysql');

const config = require('../config/database');
const storage = require('../utils/photo-storage');

const {
  acquireLock
} = require('../utils/photo-maintenance-lock');

const {
  inspectPhotos,
  GRACE_PERIOD_MS
} = require('./inspect-photos');

const KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function query(pool, sql, params = []) {
  return new Promise((resolve, reject) => {
    pool.query(sql, params, (error, result) => {
      if (error) return reject(error);
      resolve(result);
    });
  });
}

function verifyEnvironment() {
  if (
    process.env.NODE_ENV !== 'development' ||
    config.connection.host !== '127.0.0.1' ||
    config.connection.database !== 'gift_guru_dev'
  ) {
    throw new Error(
      'Cleanup restricted to local development'
    );
  }
}

function eligibleFile(info, now) {
  const timestamp = Math.max(
    info.mtimeMs,
    info.ctimeMs,
    info.birthtimeMs
  );

  return (
    info.isFile() &&
    !info.isSymbolicLink() &&
    info.uid === process.getuid() &&
    (info.mode & 0o777) === 0o600 &&
    info.nlink === 1 &&
    info.size >= 4 &&
    info.size <= storage.MAX_STORED_BYTES &&
    Number.isFinite(timestamp) &&
    now - timestamp >= GRACE_PERIOD_MS
  );
}

function verifyInspection(report) {
  if (
    report.missing ||
    report.unsafe ||
    report.unexpected ||
    report.sizeMismatch ||
    report.changedDuringScan
  ) {
    throw new Error(
      'Storage inconsistencies detected; cleanup refused'
    );
  }
}

async function cleanupPhotos(apply = false) {
  verifyEnvironment();

  const lock = await acquireLock('cleanup');
  let pool;

  try {
    pool = mysql.createPool(config.connection);

    const report = await inspectPhotos(pool);

    console.log('--- PHOTO CLEANUP INSPECTION ---');
    console.log(JSON.stringify(report, null, 2));

    verifyInspection(report);

    const entries = await fs.readdir(
      storage.STORAGE_DIR
    );

    const candidates = [];

    for (const filename of entries) {
      const key = filename.endsWith('.jpg')
        ? filename.slice(0, -4)
        : '';

      if (!KEY_PATTERN.test(key)) {
        throw new Error('Unexpected storage entry');
      }

      const references = await query(
        pool,
        'SELECT wishId FROM gift_photos ' +
        'WHERE storageKey = ? LIMIT 1',
        [key]
      );

      if (references.length) continue;

      const filenamePath = path.join(
        storage.STORAGE_DIR,
        filename
      );

      const info = await fs.lstat(filenamePath);

      if (!eligibleFile(info, Date.now())) continue;

      candidates.push({
        key,
        filenamePath,
        info
      });
    }

    if (candidates.length !== report.orphaned) {
      throw new Error(
        'Storage changed during inspection'
      );
    }

    const result = {
      mode: apply ? 'APPLY' : 'READ ONLY',
      eligiblePhotographs: candidates.length,
      eligibleBytes: candidates.reduce(
        (sum, candidate) => sum + candidate.info.size,
        0
      ),
      deletedPhotographs: 0,
      deletedBytes: 0
    };

    if (apply) {
      for (const candidate of candidates) {
        await storage.verifyStorage();

        const currentReport = await inspectPhotos(pool);

        verifyInspection(currentReport);

        const references = await query(
          pool,
          'SELECT wishId FROM gift_photos ' +
          'WHERE storageKey = ? LIMIT 1',
          [candidate.key]
        );

        if (references.length) {
          throw new Error(
            'Photograph became referenced; cleanup stopped'
          );
        }

        const current = await fs.lstat(
          candidate.filenamePath
        );

        const original = candidate.info;

        if (
          !eligibleFile(current, Date.now()) ||
          current.dev !== original.dev ||
          current.ino !== original.ino ||
          current.size !== original.size ||
          current.mtimeMs !== original.mtimeMs ||
          current.ctimeMs !== original.ctimeMs
        ) {
          throw new Error(
            'Photograph changed; cleanup stopped'
          );
        }

        const removed = await storage.deletePhoto(
          candidate.key
        );

        if (!removed) {
          throw new Error(
            'Photograph disappeared; cleanup stopped'
          );
        }

        result.deletedPhotographs++;
        result.deletedBytes += current.size;
      }
    }

    console.log('\n--- PHOTO CLEANUP RESULTS ---');
    console.log(JSON.stringify(result, null, 2));
    console.log('No database records modified');

    return result;

  } finally {
    try {
      if (pool) {
        await new Promise(resolve => pool.end(resolve));
      }
    } finally {
      await lock.release();
    }
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);

  if (
    args.length > 1 ||
    (args.length === 1 && args[0] !== '--apply')
  ) {
    console.error('Invalid cleanup arguments');
    process.exitCode = 1;
  } else {
    cleanupPhotos(args[0] === '--apply').catch(error => {
      console.error(
        'Cleanup stopped:',
        error.code || error.message
      );

      process.exitCode = 1;
    });
  }
}

module.exports = {
  cleanupPhotos,
  eligibleFile,
  verifyInspection
};
