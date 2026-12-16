const { rateLimit } = require('express-rate-limit');

const PHOTO_RETRIEVAL_WINDOW_MS = 60 * 1000;
const PHOTO_RETRIEVAL_LIMIT = 300;

const photoRetrievalRateLimit = rateLimit({
  windowMs: PHOTO_RETRIEVAL_WINDOW_MS,
  limit: PHOTO_RETRIEVAL_LIMIT,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: function (req) {
    return 'photo-retrieval:' + String(req.mobileUser.userId);
  },
  message: {
    error: 'Too many photo requests. Please try again later.'
  }
});

module.exports = {
  photoRetrievalRateLimit,
  PHOTO_RETRIEVAL_WINDOW_MS,
  PHOTO_RETRIEVAL_LIMIT
};
