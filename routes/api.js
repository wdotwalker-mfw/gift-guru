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

router.get('/me/gifts', mobileAuth, function (req, res) {
  var yearStart = new Date().getFullYear() + '-01-01 00:00:00'

  pool.query(
    'SELECT wishes.wishId, items.`desc` AS description, items.url, items.price, wishes.mustHave, wishes.createDate ' +
    'FROM wishes INNER JOIN items ON wishes.itemId = items.itemId ' +
    'WHERE wishes.userId = ? AND wishes.createDate >= ? ' +
    'ORDER BY wishes.createDate DESC, wishes.wishId DESC',
    [req.mobileUser.userId, yearStart],
    function (err, rows) {
      if (err) {
        console.error('Gift list database error:', err.code)
        return res.status(500).json({
          error: 'Unable to retrieve gift list'
        })
      }

      res.status(200).json({
        status: 'success',
        gifts: rows.map(function (gift) {
          return {
            wishId: gift.wishId,
            description: gift.description,
            url: typeof gift.url === 'string' ? gift.url.trim() : '',
            price: Number(gift.price),
            mustHave: Boolean(gift.mustHave),
            createDate: gift.createDate
          }
        })
      })
    }
  )
})

router.get('/friends', mobileAuth, function (req, res) {
  pool.query(
    'SELECT userId, name, username FROM users ' +
    'WHERE userId <> ? ORDER BY name ASC, userId ASC',
    [req.mobileUser.userId],
    function (err, rows) {
      if (err) {
        console.error('Friends list database error:', err.code)
        return res.status(500).json({
          error: 'Unable to retrieve friends list'
        })
      }

      res.status(200).json({
        status: 'success',
        friends: rows
      })
    }
  )
})


router.get('/friends/:userId/gifts', mobileAuth, function (req, res) {
  var friendId = req.params.userId

  if (!/^[1-9][0-9]*$/.test(friendId) ||
      Number(friendId) > 2147483647) {
    return res.status(400).json({
      error: 'Invalid friend ID'
    })
  }

  if (Number(friendId) === Number(req.mobileUser.userId)) {
    return res.status(403).json({
      error: 'Use your own gift list endpoint'
    })
  }

  var yearStart = new Date().getFullYear() + '-01-01 00:00:00'

  pool.query(
    'SELECT userId, name, username FROM users WHERE userId = ? LIMIT 1',
    [friendId],
    function (err, friends) {
      if (err) {
        console.error('Friend lookup error:', err.code)
        return res.status(500).json({
          error: 'Unable to retrieve friend'
        })
      }

      if (!friends.length) {
        return res.status(404).json({
          error: 'Friend not found'
        })
      }

      pool.query(
        'SELECT wishes.wishId, items.`desc` AS description, ' +
        'items.url, items.price, wishes.mustHave, ' +
        'wishes.purchaseStatus, wishes.purchasedByUserId, ' +
        'wishes.createDate FROM wishes ' +
        'INNER JOIN items ON wishes.itemId = items.itemId ' +
        'WHERE wishes.userId = ? AND wishes.createDate >= ? ' +
        'ORDER BY wishes.createDate DESC, wishes.wishId DESC',
        [friendId, yearStart],
        function (giftError, rows) {
          if (giftError) {
            console.error('Friend gift list error:', giftError.code)
            return res.status(500).json({
              error: 'Unable to retrieve friend gift list'
            })
          }

          res.status(200).json({
            status: 'success',
            friend: friends[0],
            gifts: rows.map(function (gift) {
              var purchased = Boolean(gift.purchaseStatus)
              var purchasedByMe = purchased &&
                Number(gift.purchasedByUserId) ===
                Number(req.mobileUser.userId)

              return {
                wishId: gift.wishId,
                description: gift.description,
                url: typeof gift.url === 'string' ? gift.url.trim() : '',
                price: Number(gift.price),
                mustHave: Boolean(gift.mustHave),
                purchaseStatus: purchased,
                purchasedByMe: purchasedByMe,
                canPurchase: !purchased,
                canUnpurchase: purchasedByMe,
                createDate: gift.createDate
              }
            })
          })
        }
      )
    }
  )
})


router.post('/gifts/:wishId/purchase', mobileAuth, function (req, res) {
  var wishId = req.params.wishId

  if (!/^[1-9][0-9]*$/.test(wishId) ||
      Number(wishId) > 2147483647) {
    return res.status(400).json({
      error: 'Invalid gift ID'
    })
  }

  var yearStart = new Date().getFullYear() + '-01-01 00:00:00'

  pool.query(
    'UPDATE wishes SET purchaseStatus = 1, purchasedByUserId = ? ' +
    'WHERE wishId = ? AND userId <> ? ' +
    'AND createDate >= ? ' +
    'AND COALESCE(purchaseStatus, 0) = 0',
    [
      req.mobileUser.userId,
      wishId,
      req.mobileUser.userId,
      yearStart
    ],
    function (err, result) {
      if (err) {
        console.error('Gift purchase error:', err.code)
        return res.status(500).json({
          error: 'Unable to purchase gift'
        })
      }

      if (!result.affectedRows) {
        return res.status(409).json({
          error: 'Gift is unavailable for purchase'
        })
      }

      res.status(200).json({
        status: 'success',
        wishId: Number(wishId),
        purchaseStatus: true,
        purchasedByMe: true
      })
    }
  )
})


router.delete('/gifts/:wishId/purchase', mobileAuth, function (req, res) {
  var wishId = req.params.wishId

  if (!/^[1-9][0-9]*$/.test(wishId) ||
      Number(wishId) > 2147483647) {
    return res.status(400).json({
      error: 'Invalid gift ID'
    })
  }

  var yearStart = new Date().getFullYear() + '-01-01 00:00:00'

  pool.query(
    'UPDATE wishes SET purchaseStatus = 0, purchasedByUserId = NULL ' +
    'WHERE wishId = ? AND purchasedByUserId = ? ' +
    'AND userId <> ? AND purchaseStatus = 1 ' +
    'AND createDate >= ?',
    [
      wishId,
      req.mobileUser.userId,
      req.mobileUser.userId,
      yearStart
    ],
    function (err, result) {
      if (err) {
        console.error('Undo purchase error:', err.code)
        return res.status(500).json({
          error: 'Unable to undo purchase'
        })
      }

      if (!result.affectedRows) {
        return res.status(409).json({
          error: 'Unable to undo this purchase'
        })
      }

      res.status(200).json({
        status: 'success',
        wishId: Number(wishId),
        purchaseStatus: false,
        purchasedByMe: false
      })
    }
  )
})

module.exports = router
