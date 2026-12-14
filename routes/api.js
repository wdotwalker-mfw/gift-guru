var express = require('express')
var router = express.Router()

router.use(function (req, res, next) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Pragma', 'no-cache')
  next()
})
var mysql = require('mysql')
var bcrypt = require('bcrypt-nodejs')
var jwt = require('jsonwebtoken')
var dbconfig = require('../config/database')

var pool = mysql.createPool(dbconfig.connection)

router.get('/health', function (req, res) {
  res.status(200).json({
    status: 'ok',
    service: 'Gift Guru API',
    version: '1.0.0'
  })
})

var loginRateLimit = require('../middleware/login-rate-limit')

router.post('/login', loginRateLimit, function (req, res) {
  var username = req.body && req.body.username
  var password = req.body && req.body.password
  var secret = process.env.MOBILE_JWT_SECRET

  if (!secret) {
    return res.status(503).json({
      error: 'Authentication service unavailable'
    })
  }

  if (
    typeof username !== 'string' ||
    typeof password !== 'string' ||
    !username.trim() ||
    !password ||
    username.length > 255 ||
    password.length > 72
  ) {
    return res.status(400).json({
      error: 'Valid username and password are required'
    })
  }

  pool.query(
    'SELECT userId, name, username, email, password FROM users WHERE username = ? LIMIT 1',
    [username.trim()],
    function (err, rows) {
      if (err) {
        console.error('Mobile login database error:', err.code)
        return res.status(500).json({
          error: 'Unable to process login'
        })
      }

      try {
        if (!rows.length ||
            !bcrypt.compareSync(password, rows[0].password)) {
          return res.status(401).json({
            error: 'Invalid username or password'
          })
        }

        var user = rows[0]

        var token = jwt.sign(
          { username: user.username },
          secret,
          {
            algorithm: 'HS256',
            subject: String(user.userId),
            issuer: 'gift-guru-api',
            audience: 'gift-guru-ios',
            expiresIn: '15m'
          }
        )

        res.status(200).json({
          status: 'success',
          token: token,
          tokenType: 'Bearer',
          expiresIn: 900,
          user: {
            userId: user.userId,
            name: user.name,
            username: user.username,
            email: user.email
          }
        })
      } catch (authError) {
        console.error('Mobile authentication error:', authError.name)
        return res.status(500).json({
          error: 'Unable to process login'
        })
      }
    }
  )
})


var mobileAuth = require('../middleware/mobile-auth')

router.get('/me', mobileAuth, function (req, res) {
  pool.query(
    'SELECT userId, name, username, email FROM users WHERE userId = ? LIMIT 1',
    [req.mobileUser.userId],
    function (err, rows) {
      if (err) {
        return res.status(500).json({
          error: 'Unable to retrieve profile'
        })
      }

      if (!rows.length) {
        return res.status(401).json({
          error: 'User account not found'
        })
      }

      res.status(200).json({
        status: 'success',
        user: rows[0]
      })
    }
  )
})

module.exports = router
