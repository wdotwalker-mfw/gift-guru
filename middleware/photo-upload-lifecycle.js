const {
  reserveUploadSlot,
  receivePhoto
} = require('./photo-upload');

const UPLOAD_TIMEOUT_MS = 30000;

function protectedPhotoUpload(handler) {
  return function (req, res, next) {
    const release = reserveUploadSlot();

    if (!release) {
      res.setHeader('Retry-After', '5');

      return res.status(503).json({
        error: 'Photo uploads are busy. Please try again.'
      });
    }

    let processing = false;
    let cancelled = false;
    let timer;

    function cleanup() {
      clearTimeout(timer);
      req.removeListener('aborted', cancel);
      res.removeListener('close', cancel);
      res.removeListener('finish', finish);
      release();
    }

    function cancel() {
      cancelled = true;
      clearTimeout(timer);

      if (!processing) {
        cleanup();
      }
    }

    function finish() {
      if (!processing) {
        cleanup();
      }
    }

    req.once('aborted', cancel);
    res.once('close', cancel);
    res.once('finish', finish);

    timer = setTimeout(() => {
      cancelled = true;

      if (!res.headersSent && !res.destroyed) {
        res.setHeader('Connection', 'close');

        res.status(408).json({
          error: 'Photo upload timed out. Please try again.'
        });
      }

      req.destroy();
      cleanup();

    }, UPLOAD_TIMEOUT_MS);

    try {
      receivePhoto(req, res, async function () {
        if (cancelled || res.destroyed) {
          cleanup();
          return;
        }

        clearTimeout(timer);
        processing = true;

        try {
          await handler(req, res);

        } catch (error) {
          if (!cancelled && !res.destroyed) {
            next(error);
          }

        } finally {
          processing = false;

          if (req.file) {
            delete req.file.buffer;
          }

          cleanup();
        }
      });

    } catch (error) {
      cleanup();

      if (!res.destroyed) {
        next(error);
      }
    }
  };
}

module.exports = {
  protectedPhotoUpload,
  UPLOAD_TIMEOUT_MS
};
