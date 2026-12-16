'use strict';

const storage = require('./photo-storage');

function photoError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function getConnection(pool) {
  return new Promise((resolve, reject) => {
    pool.getConnection((error, connection) => {
      if (error) return reject(error);
      resolve(connection);
    });
  });
}

function query(connection, sql, params = []) {
  return new Promise((resolve, reject) => {
    connection.query(sql, params, (error, rows) => {
      if (error) return reject(error);
      resolve(rows);
    });
  });
}

function transactionAction(connection, action) {
  return new Promise((resolve, reject) => {
    connection[action](error => {
      if (error) return reject(error);
      resolve();
    });
  });
}

async function cleanupPhoto(storageKey) {
  if (!storageKey) return;

  try {
    await storage.deletePhoto(storageKey);
  } catch (error) {
    console.error(
      'Photo cleanup deferred:',
      error.code || error.name
    );
  }
}

async function associatePhoto(pool, userId, wishId, photo) {
  if (
    !Number.isInteger(userId) ||
    userId < 1 ||
    userId > 2147483647 ||
    !Number.isInteger(wishId) ||
    wishId < 1 ||
    wishId > 2147483647
  ) {
    throw photoError('Invalid gift association', 400);
  }

  if (
    !photo ||
    !Buffer.isBuffer(photo.buffer) ||
    photo.contentType !== 'image/jpeg' ||
    !Number.isInteger(photo.width) ||
    !Number.isInteger(photo.height) ||
    photo.width < 1 ||
    photo.height < 1 ||
    photo.width > 1200 ||
    photo.height > 1200 ||
    photo.size !== photo.buffer.length
  ) {
    throw photoError('Invalid processed photograph', 400);
  }

  if (photo.size > storage.MAX_STORED_BYTES) {
    throw photoError('Processed photograph is too large', 413);
  }

  let connection;
  let newKey;
  let previousKey;
  let transactionStarted = false;
  let commitAttempted = false;

  try {
    newKey = await storage.savePhoto(photo.buffer);

    connection = await getConnection(pool);

    await query(
      connection,
      'SET TRANSACTION ISOLATION LEVEL READ COMMITTED'
    );

    await transactionAction(
      connection,
      'beginTransaction'
    );

    transactionStarted = true;

    const year = new Date().getFullYear();

    const gifts = await query(
      connection,
      'SELECT wishId FROM wishes ' +
      'WHERE wishId = ? AND userId = ? ' +
      'AND createDate >= ? AND createDate < ? ' +
      'FOR UPDATE',
      [
        wishId,
        userId,
        year + '-01-01 00:00:00',
        (year + 1) + '-01-01 00:00:00'
      ]
    );

    if (gifts.length !== 1) {
      throw photoError('Gift not found', 404);
    }

    const existing = await query(
      connection,
      'SELECT storageKey FROM gift_photos ' +
      'WHERE wishId = ? FOR UPDATE',
      [wishId]
    );

    if (existing.length) {
      previousKey = existing[0].storageKey;

      await query(
        connection,
        'UPDATE gift_photos SET ' +
        'storageKey = ?, contentType = ?, ' +
        'width = ?, height = ?, byteSize = ? ' +
        'WHERE wishId = ?',
        [
          newKey,
          photo.contentType,
          photo.width,
          photo.height,
          photo.size,
          wishId
        ]
      );

    } else {
      await query(
        connection,
        'INSERT INTO gift_photos ' +
        '(wishId, storageKey, contentType, ' +
        'width, height, byteSize) ' +
        'VALUES (?, ?, ?, ?, ?, ?)',
        [
          wishId,
          newKey,
          photo.contentType,
          photo.width,
          photo.height,
          photo.size
        ]
      );
    }

    commitAttempted = true;

    await transactionAction(connection, 'commit');

    transactionStarted = false;

  } catch (error) {
    let safeToDelete = !transactionStarted;

    if (connection) {
      if (commitAttempted) {
        connection.destroy();
        connection = null;
        safeToDelete = false;

        console.error(
          'Photo commit outcome uncertain; cleanup deferred'
        );

      } else if (transactionStarted) {
        try {
          await transactionAction(connection, 'rollback');
          safeToDelete = true;

        } catch (rollbackError) {
          connection.destroy();
          connection = null;
          safeToDelete = false;

          console.error(
            'Photo rollback uncertain; cleanup deferred'
          );
        }

      } else {
        connection.destroy();
        connection = null;
      }
    }

    if (newKey && safeToDelete) {
      await cleanupPhoto(newKey);
    }

    throw error;

  } finally {
    if (connection) {
      connection.release();
    }
  }

  await cleanupPhoto(previousKey);

  return {
    wishId,
    stored: true,
    replaced: Boolean(previousKey),
    photo: {
      contentType: photo.contentType,
      width: photo.width,
      height: photo.height,
      size: photo.size
    }
  };
}

async function removePhoto(pool, userId, wishId) {
  if (
    !Number.isInteger(userId) ||
    userId < 1 ||
    userId > 2147483647 ||
    !Number.isInteger(wishId) ||
    wishId < 1 ||
    wishId > 2147483647
  ) {
    throw photoError('Invalid gift association', 400);
  }

  let connection;
  let previousKey;
  let transactionStarted = false;
  let commitAttempted = false;

  try {
    connection = await getConnection(pool);

    await query(
      connection,
      'SET TRANSACTION ISOLATION LEVEL READ COMMITTED'
    );

    await transactionAction(
      connection,
      'beginTransaction'
    );

    transactionStarted = true;

    const year = new Date().getFullYear();

    const gifts = await query(
      connection,
      'SELECT wishId FROM wishes ' +
      'WHERE wishId = ? AND userId = ? ' +
      'AND createDate >= ? AND createDate < ? ' +
      'FOR UPDATE',
      [
        wishId,
        userId,
        year + '-01-01 00:00:00',
        (year + 1) + '-01-01 00:00:00'
      ]
    );

    if (gifts.length !== 1) {
      throw photoError('Gift not found', 404);
    }

    const existing = await query(
      connection,
      'SELECT storageKey FROM gift_photos ' +
      'WHERE wishId = ? FOR UPDATE',
      [wishId]
    );

    if (existing.length) {
      previousKey = existing[0].storageKey;

      const result = await query(
        connection,
        'DELETE FROM gift_photos WHERE wishId = ?',
        [wishId]
      );

      if (result.affectedRows !== 1) {
        throw new Error(
          'Unexpected photograph deletion result'
        );
      }
    }

    commitAttempted = true;

    await transactionAction(connection, 'commit');

    transactionStarted = false;

  } catch (error) {
    if (connection) {
      if (commitAttempted) {
        connection.destroy();
        connection = null;

        console.error(
          'Photo deletion commit uncertain; cleanup deferred'
        );

      } else if (transactionStarted) {
        try {
          await transactionAction(
            connection,
            'rollback'
          );

        } catch (rollbackError) {
          connection.destroy();
          connection = null;

          console.error(
            'Photo deletion rollback uncertain; cleanup deferred'
          );
        }

      } else {
        connection.destroy();
        connection = null;
      }
    }

    throw error;

  } finally {
    if (connection) {
      connection.release();
    }
  }

  await cleanupPhoto(previousKey);

  return {
    wishId,
    removed: Boolean(previousKey),
    hasPhoto: false,
    photoUrl: null
  };
}

module.exports = {
  associatePhoto,
  removePhoto
};
