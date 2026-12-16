'use strict';

require('dotenv').config();

const fs = require('node:fs/promises');
const path = require('node:path');
const mysql = require('mysql');
const config = require('../config/database');
const storage = require('../utils/photo-storage');

const GRACE_PERIOD_MS = 24 * 60 * 60 * 1000;

const KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function inspectPhotos(pool) {
  await storage.verifyStorage();

  const rows = await new Promise((resolve, reject) => {
    pool.query(
      'SELECT storageKey, byteSize FROM gift_photos',
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );
  });

  const references = new Map();

  for (const row of rows) {
    if (!KEY_PATTERN.test(row.storageKey)) {
      throw new Error('Invalid database storage key');
    }

    references.set(
      row.storageKey,
      Number(row.byteSize)
    );
  }

  const entries = await fs.readdir(
    storage.STORAGE_DIR
  );

  const seen = new Set();
  const now = Date.now();

  const report = {
    databaseReferences: references.size,
    directoryEntries: entries.length,
    referenced: 0,
    orphaned: 0,
    recentUnreferenced: 0,
    missing: 0,
    unsafe: 0,
    unexpected: 0,
    sizeMismatch: 0,
    changedDuringScan: 0,
    orphanedBytes: 0
  };

  for (const filename of entries) {
    const key = filename.endsWith('.jpg')
      ? filename.slice(0, -4)
      : '';

    if (!KEY_PATTERN.test(key)) {
      report.unexpected++;
      continue;
    }

    seen.add(key);

    let info;

    try {
      info = await fs.lstat(
        path.join(storage.STORAGE_DIR, filename)
      );
    } catch (error) {
      if (error.code === 'ENOENT') {
        report.changedDuringScan++;
        continue;
      }

      throw error;
    }

    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.uid !== process.getuid() ||
      (info.mode & 0o777) !== 0o600 ||
      info.nlink !== 1 ||
      info.size < 4 ||
      info.size > storage.MAX_STORED_BYTES
    ) {
      report.unsafe++;
      continue;
    }

    if (references.has(key)) {
      if (info.size !== references.get(key)) {
        report.sizeMismatch++;
      } else {
        report.referenced++;
      }

      continue;
    }

    const newestTimestamp = Math.max(
      info.mtimeMs,
      info.ctimeMs,
      info.birthtimeMs
    );

    if (now - newestTimestamp < GRACE_PERIOD_MS) {
      report.recentUnreferenced++;
      continue;
    }

    report.orphaned++;
    report.orphanedBytes += info.size;
  }

  for (const key of references.keys()) {
    if (!seen.has(key)) {
      report.missing++;
    }
  }

  return report;
}

async function main() {
  if (
    process.env.NODE_ENV !== 'development' ||
    config.connection.host !== '127.0.0.1' ||
    config.connection.database !== 'gift_guru_dev'
  ) {
    throw new Error(
      'Inspection restricted to local development'
    );
  }

  const pool = mysql.createPool(config.connection);

  try {
    console.log('--- PHOTO STORAGE INSPECTION ---');
    console.log('Mode: READ ONLY');
    console.log('Grace period: 24 hours');

    const report = await inspectPhotos(pool);

    console.log(JSON.stringify(report, null, 2));

    console.log('No photographs deleted');
    console.log('No database records modified');

  } finally {
    await new Promise(resolve => pool.end(resolve));
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(
      'Inspection failed:',
      error.code || error.message
    );

    process.exitCode = 1;
  });
}

module.exports = {
  inspectPhotos,
  GRACE_PERIOD_MS
};
