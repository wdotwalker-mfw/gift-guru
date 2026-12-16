const multer = require('multer');
const { rateLimit } = require('express-rate-limit');
const {
  MAX_UPLOAD_BYTES
} = require('../utils/photo-processing');

const MAX_CONCURRENT_UPLOADS = 2;

let activeUploads = 0;

const photoUploadRateLimit = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: function (req) {
    return 'photo-upload:' + String(req.mobileUser.userId);
  },
  message: {
    error: 'Too many photo uploads. Please try again later.'
  }
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
    fields: 0,
    parts: 2,
    headerPairs: 50
  }
}).single('photo');

function reserveUploadSlot() {
  if (activeUploads >= MAX_CONCURRENT_UPLOADS) {
    return null;
  }

  activeUploads++;

  let released = false;

  return function release() {
    if (!released) {
      released = true;
      activeUploads--;
    }
  };
}

function receivePhoto(req, res, next) {
  if (!req.is('multipart/form-data')) {
    return res.status(415).json({
      error: 'Multipart photo upload required'
    });
  }

  upload(req, res, function (error) {
    if (error) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: 'Image exceeds the 10 MB limit'
        });
      }

      return res.status(400).json({
        error: 'Invalid photo upload'
      });
    }

    if (!req.file || !req.file.buffer ||
        req.file.buffer.length === 0) {
      return res.status(400).json({
        error: 'A photo is required'
      });
    }

    next();
  });
}

module.exports = {
  photoUploadRateLimit,
  reserveUploadSlot,
  receivePhoto,
  MAX_CONCURRENT_UPLOADS
};
