const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');

const STORAGE_DIR = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'GiftGuru',
  'Photos'
);

const MAX_STORED_BYTES = 2 * 1024 * 1024;

const KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function verifyStorage() {
  if (process.env.NODE_ENV !== 'development') {
    throw new Error(
      'Local photo storage is restricted to development'
    );
  }

  const info = await fs.lstat(STORAGE_DIR);

  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid() ||
    (info.mode & 0o777) !== 0o700
  ) {
    throw new Error('Unsafe photo storage directory');
  }

  const resolved = await fs.realpath(STORAGE_DIR);

  if (resolved !== STORAGE_DIR) {
    throw new Error('Unexpected photo storage path');
  }
}

function photoPath(storageKey) {
  if (
    typeof storageKey !== 'string' ||
    !KEY_PATTERN.test(storageKey)
  ) {
    throw new Error('Invalid photo storage key');
  }

  return path.join(
    STORAGE_DIR,
    storageKey + '.jpg'
  );
}

async function savePhoto(buffer) {
  await verifyStorage();

  if (
    !Buffer.isBuffer(buffer) ||
    buffer.length < 4 ||
    buffer.length > MAX_STORED_BYTES ||
    buffer[0] !== 0xff ||
    buffer[1] !== 0xd8 ||
    buffer[2] !== 0xff ||
    buffer[buffer.length - 2] !== 0xff ||
    buffer[buffer.length - 1] !== 0xd9
  ) {
    throw new Error('Invalid processed photograph');
  }

  const storageKey = randomUUID();
  const filename = photoPath(storageKey);

  const handle = await fs.open(
    filename,
    constants.O_WRONLY |
    constants.O_CREAT |
    constants.O_EXCL |
    constants.O_NOFOLLOW,
    0o600
  );

  try {
    try {
      await handle.writeFile(buffer);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await fs.unlink(filename).catch(() => {});
    throw error;
  }

  return storageKey;
}

async function readPhoto(storageKey) {
  await verifyStorage();

  const handle = await fs.open(
    photoPath(storageKey),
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
      info.size < 4 ||
      info.size > MAX_STORED_BYTES
    ) {
      throw new Error('Unsafe stored photograph');
    }

    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function deletePhoto(storageKey) {
  await verifyStorage();

  try {
    await fs.unlink(photoPath(storageKey));
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false;
    }

    throw error;
  }
}

module.exports = {
  savePhoto,
  readPhoto,
  deletePhoto,
  verifyStorage,
  STORAGE_DIR,
  MAX_STORED_BYTES
};
