var jwt = require('jsonwebtoken')
var mysql = require('mysql')
var dbconfig = require('../config/database')

var pool = mysql.createPool(dbconfig.connection)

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

    if (
      !decoded ||
      typeof decoded !== 'object' ||
      !Number.isInteger(decoded.exp) ||
      typeof decoded.sub !== 'string' ||
      !/^[1-9][0-9]*$/.test(decoded.sub) ||
      Number(decoded.sub) > 2147483647 ||
      typeof decoded.username !== 'string' ||
      !decoded.username.trim()
    ) {
      return res.status(401).json({
        error: 'Invalid authentication token'
      })
    }

    pool.query(
      'SELECT userId, username FROM users WHERE userId = ? LIMIT 1',
      [decoded.sub],
      function (dbError, rows) {
        if (dbError) {
          console.error('Mobile account validation error:', dbError.code)
          return res.status(503).json({
            error: 'Authentication service unavailable'
          })
        }

        if (!rows.length || rows[0].username !== decoded.username) {
          return res.status(401).json({
            error: 'Invalid or inactive user account'
          })
        }

        req.mobileUser = {
          userId: rows[0].userId,
          username: rows[0].username
        }

        next()
      }
    )
  })
}
