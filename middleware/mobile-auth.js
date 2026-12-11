var jwt = require('jsonwebtoken')

module.exports = function (req, res, next) {
  var authorization = req.headers.authorization
  var secret = process.env.MOBILE_JWT_SECRET

  if (!secret) {
    return res.status(503).json({
      error: 'Authentication service unavailable'
    })
  }

  if (typeof authorization !== 'string' ||
      !/^Bearer\s+\S+$/i.test(authorization)) {
    return res.status(401).json({
      error: 'Authentication required'
    })
  }

  var token = authorization.replace(/^Bearer\s+/i, '')

  jwt.verify(token, secret, {
    algorithms: ['HS256'],
    issuer: 'gift-guru-api',
    audience: 'gift-guru-ios'
  }, function (err, decoded) {
    if (err) {
      return res.status(401).json({
        error: 'Invalid or expired token'
      })
    }

    req.mobileUser = {
      userId: decoded.sub,
      username: decoded.username
    }

    next()
  })
}
