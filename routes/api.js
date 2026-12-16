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
var items = require('../actions/items')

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
  var year = new Date().getFullYear()
  var yearStart = year + '-01-01 00:00:00'
  var nextYearStart = (year + 1) + '-01-01 00:00:00'

  pool.query(
    'SELECT wishes.wishId, items.`desc` AS description, items.url, items.price, items.imageUrl, items.size, items.color, wishes.mustHave, wishes.createDate, ' +
    'gift_photos.wishId AS photoWishId ' +
    'FROM wishes INNER JOIN items ON wishes.itemId = items.itemId ' +
    'LEFT JOIN gift_photos ON gift_photos.wishId = wishes.wishId ' +
    'WHERE wishes.userId = ? AND wishes.createDate >= ? ' +
    'AND wishes.createDate < ? ' +
    'ORDER BY wishes.createDate DESC, wishes.wishId DESC',
    [req.mobileUser.userId, yearStart, nextYearStart],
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
            imageUrl: gift.imageUrl,
            hasPhoto: Boolean(gift.photoWishId),
            photoUrl: gift.photoWishId
              ? '/api/v1/gifts/' + gift.wishId + '/photo'
              : null,
            size: gift.size,
            color: gift.color,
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

  var year = new Date().getFullYear()
  var yearStart = year + '-01-01 00:00:00'
  var nextYearStart = (year + 1) + '-01-01 00:00:00'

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
        'items.url, items.price, items.imageUrl, items.size, items.color, ' +
        'wishes.mustHave, ' +
        'wishes.purchaseStatus, wishes.purchasedByUserId, ' +
        'wishes.createDate, gift_photos.wishId AS photoWishId ' +
        'FROM wishes ' +
        'INNER JOIN items ON wishes.itemId = items.itemId ' +
        'LEFT JOIN gift_photos ON gift_photos.wishId = wishes.wishId ' +
        'WHERE wishes.userId = ? AND wishes.createDate >= ? ' +
        'AND wishes.createDate < ? ' +
        'ORDER BY wishes.createDate DESC, wishes.wishId DESC',
        [friendId, yearStart, nextYearStart],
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
                imageUrl: gift.imageUrl,
                hasPhoto: Boolean(gift.photoWishId),
                photoUrl: gift.photoWishId
                  ? '/api/v1/gifts/' + gift.wishId + '/photo'
                  : null,
                size: gift.size,
                color: gift.color,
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


var withPurchaseTransaction = require('../utils/purchase-transaction')

function handlePurchaseError(res, err, message) {
  if (err.status === 401 || err.status === 409) {
    return res.status(err.status).json({
      error: err.message
    })
  }

  if (err.code === 'ER_LOCK_DEADLOCK' ||
      err.code === 'ER_LOCK_WAIT_TIMEOUT') {
    return res.status(409).json({
      error: 'Purchase conflict. Refresh and try again.'
    })
  }

  console.error('Purchase transaction error:', err.code || err.name)

  return res.status(500).json({
    error: message
  })
}

function updateIndividualPurchase(req, res, purchasing) {
  var wishId = req.params.wishId

  if (!/^[1-9][0-9]*$/.test(wishId) ||
      Number(wishId) > 2147483647) {
    return res.status(400).json({
      error: 'Invalid gift ID'
    })
  }

  var userId = req.mobileUser.userId
  var year = new Date().getFullYear()
  var yearStart = year + '-01-01 00:00:00'
  var nextYearStart = (year + 1) + '-01-01 00:00:00'

  var sql
  var params

  if (purchasing) {
    sql = 'UPDATE wishes SET purchaseStatus = 1, purchasedByUserId = ? ' +
      'WHERE wishId = ? AND userId <> ? ' +
      'AND createDate >= ? AND createDate < ? ' +
      'AND COALESCE(purchaseStatus, 0) = 0'

    params = [
      userId,
      wishId,
      userId,
      yearStart,
      nextYearStart
    ]
  } else {
    sql = 'UPDATE wishes SET purchaseStatus = 0, purchasedByUserId = NULL ' +
      'WHERE wishId = ? AND purchasedByUserId = ? ' +
      'AND userId <> ? AND purchaseStatus = 1 ' +
      'AND createDate >= ? AND createDate < ?'

    params = [
      wishId,
      userId,
      userId,
      yearStart,
      nextYearStart
    ]
  }

  withPurchaseTransaction(
    pool,
    userId,
    function (connection, finish) {
      connection.query(sql, params, function (err, result) {
        if (err) {
          return finish(err)
        }

        if (result.affectedRows !== 1) {
          var conflict = new Error(
            purchasing
              ? 'Gift is unavailable for purchase'
              : 'Unable to undo this purchase'
          )

          conflict.status = 409
          return finish(conflict)
        }

        finish(null, {
          status: 'success',
          wishId: Number(wishId),
          purchaseStatus: purchasing,
          purchasedByMe: purchasing
        })
      })
    },
    function (err, result) {
      if (err) {
        return handlePurchaseError(
          res,
          err,
          purchasing
            ? 'Unable to purchase gift'
            : 'Unable to undo purchase'
        )
      }

      res.status(200).json(result)
    }
  )
}

router.post('/gifts/:wishId/purchase', mobileAuth, function (req, res) {
  updateIndividualPurchase(req, res, true)
})

router.delete('/gifts/:wishId/purchase', mobileAuth, function (req, res) {
  updateIndividualPurchase(req, res, false)
})


router.get('/me/purchases', mobileAuth, function (req, res) {
  var year = new Date().getFullYear()
  var yearStart = year + '-01-01 00:00:00'
  var nextYearStart = (year + 1) + '-01-01 00:00:00'

  pool.query(
    'SELECT wishes.wishId, items.`desc` AS description, ' +
    'items.url, items.price, items.imageUrl, items.size, items.color, ' +
    'wishes.mustHave, ' +
    'wishes.createDate, users.userId AS recipientId, ' +
    'users.name AS recipientName, ' +
    'gift_photos.wishId AS photoWishId ' +
    'FROM wishes ' +
    'INNER JOIN items ON wishes.itemId = items.itemId ' +
    'LEFT JOIN gift_photos ON gift_photos.wishId = wishes.wishId ' +
    'INNER JOIN users ON wishes.userId = users.userId ' +
    'WHERE wishes.purchasedByUserId = ? ' +
    'AND wishes.purchaseStatus = 1 ' +
    'AND wishes.userId <> ? ' +
    'AND wishes.createDate >= ? ' +
    'AND wishes.createDate < ? ' +
    'ORDER BY users.name ASC, users.userId ASC, wishes.wishId DESC',
    [
      req.mobileUser.userId,
      req.mobileUser.userId,
      yearStart,
      nextYearStart
    ],
    function (err, rows) {
      if (err) {
        console.error('My purchases database error:', err.code)
        return res.status(500).json({
          error: 'Unable to retrieve purchases'
        })
      }

      res.status(200).json({
        status: 'success',
        purchases: rows.map(function (gift) {
          return {
            wishId: gift.wishId,
            recipientId: gift.recipientId,
            recipientName: gift.recipientName,
            description: gift.description,
            url: typeof gift.url === 'string' ? gift.url.trim() : '',
            price: Number(gift.price),
            imageUrl: gift.imageUrl,
            hasPhoto: Boolean(gift.photoWishId),
            photoUrl: gift.photoWishId
              ? '/api/v1/gifts/' + gift.wishId + '/photo'
              : null,
            size: gift.size,
            color: gift.color,
            mustHave: Boolean(gift.mustHave),
            purchaseStatus: true,
            purchasedByMe: true,
            canUnpurchase: true,
            createDate: gift.createDate
          }
        })
      })
    }
  )
})


router.post('/me/gifts', mobileAuth, function (req, res) {
  var body = req.body || {}

  if (typeof body.description !== 'string' ||
      !body.description.trim() ||
      body.description.trim().length > 500) {
    return res.status(400).json({
      error: 'Description must contain 1 to 500 characters'
    })
  }

  if (typeof body.url !== 'string' ||
      !body.url.trim() ||
      body.url.trim().length > 4096) {
    return res.status(400).json({
      error: 'A valid product URL is required'
    })
  }

  var productUrl

  try {
    productUrl = new URL(body.url.trim())

    if (!['http:', 'https:'].includes(productUrl.protocol) ||
        !productUrl.hostname ||
        productUrl.username ||
        productUrl.password ||
        productUrl.href.length > 4096) {
      throw new Error('Invalid URL')
    }
  } catch (err) {
    return res.status(400).json({
      error: 'Product URL must be a valid HTTP or HTTPS URL'
    })
  }

  if (typeof body.price !== 'number' ||
      !Number.isFinite(body.price) ||
      body.price < 0 ||
      body.price > 99999999.99 ||
      Math.abs(body.price * 100 -
        Math.round(body.price * 100)) > 0.000001) {
    return res.status(400).json({
      error: 'Price must be a valid non-negative amount with up to two decimal places'
    })
  }

  if (body.mustHave !== undefined &&
      typeof body.mustHave !== 'boolean') {
    return res.status(400).json({
      error: 'Must Have must be true or false'
    })
  }

  var imageUrl = null
  var size = null
  var color = null

  if (body.imageUrl !== undefined && body.imageUrl !== null) {
    if (typeof body.imageUrl !== 'string' ||
        body.imageUrl.trim().length > 4096) {
      return res.status(400).json({
        error: 'Image URL must contain no more than 4096 characters'
      })
    }

    if (body.imageUrl.trim()) {
      try {
        var parsedImage = new URL(body.imageUrl.trim())
        var hostname = parsedImage.hostname.toLowerCase()

        if (hostname.startsWith('[') &&
            hostname.endsWith(']')) {
          hostname = hostname.slice(1, -1)
        }

        while (hostname.endsWith('.')) {
          hostname = hostname.slice(0, -1)
        }

        if (parsedImage.protocol !== 'https:' ||
            parsedImage.username ||
            parsedImage.password ||
            (parsedImage.port && parsedImage.port !== '443') ||
            parsedImage.href.length > 4096 ||
            require('ipaddr.js').isValid(hostname) ||
            !hostname.includes('.') ||
            hostname.endsWith('.localhost') ||
            hostname.endsWith('.local') ||
            hostname.endsWith('.internal')) {
          throw new Error('Invalid image URL')
        }

        imageUrl = parsedImage.href
      } catch (err) {
        return res.status(400).json({
          error: 'Image URL must be a valid public HTTPS URL'
        })
      }
    }
  }

  if (body.size !== undefined && body.size !== null) {
    if (typeof body.size !== 'string' ||
        body.size.trim().length > 100) {
      return res.status(400).json({
        error: 'Size must contain no more than 100 characters'
      })
    }

    size = body.size.trim() || null
  }

  if (body.color !== undefined && body.color !== null) {
    if (typeof body.color !== 'string' ||
        body.color.trim().length > 150) {
      return res.status(400).json({
        error: 'Color must contain no more than 150 characters'
      })
    }

    color = body.color.trim() || null
  }

  var description = body.description.trim()
  var url = productUrl.href
  var price = body.price.toFixed(2)
  var mustHave = body.mustHave === true

  pool.getConnection(function (err, connection) {
    if (err) {
      console.error('Add gift connection error:', err.code)
      return res.status(503).json({
        error: 'Database service unavailable'
      })
    }

    function rollback(error) {
      console.error('Add gift transaction error:', error.code)

      connection.rollback(function (rollbackError) {
        if (rollbackError) {
          connection.destroy()
        } else {
          connection.release()
        }

        res.status(500).json({
          error: 'Unable to add gift'
        })
      })
    }

    connection.beginTransaction(function (transactionError) {
      if (transactionError) {
        connection.destroy()
        return res.status(500).json({
          error: 'Unable to start gift transaction'
        })
      }

      connection.query(
        'INSERT INTO items (`desc`, url, price, imageUrl, size, color) VALUES (?, ?, ?, ?, ?, ?)',
        [description, url, price, imageUrl, size, color],
        function (itemError, item) {
          if (itemError) return rollback(itemError)

          connection.query(
            'INSERT INTO wishes ' +
            '(itemId, userId, mustHave, purchaseStatus, purchasedByUserId) ' +
            'VALUES (?, ?, ?, 0, NULL)',
            [
              item.insertId,
              req.mobileUser.userId,
              mustHave ? 1 : 0
            ],
            function (wishError, wish) {
              if (wishError) return rollback(wishError)

              connection.query(
                'SELECT createDate FROM wishes WHERE wishId = ?',
                [wish.insertId],
                function (readError, rows) {
                  if (readError) return rollback(readError)

                  if (!rows.length) {
                    return rollback(new Error('Gift not found'))
                  }

                  connection.commit(function (commitError) {
                    if (commitError) return rollback(commitError)

                    connection.release()

                    res.status(201).json({
                      status: 'success',
                      gift: {
                        wishId: wish.insertId,
                        description: description,
                        url: url,
                        price: Number(price),
                        imageUrl: imageUrl,
                        hasPhoto: false,
                        photoUrl: null,
                        size: size,
                        color: color,
                        mustHave: mustHave,
                        createDate: rows[0].createDate
                      }
                    })
                  })
                }
              )
            }
          )
        }
      )
    })
  })
})


router.put('/me/gifts/:wishId', mobileAuth, function (req, res) {
  var wishId = req.params.wishId
  var body = req.body || {}

  if (!/^[1-9][0-9]*$/.test(wishId) ||
      Number(wishId) > 2147483647) {
    return res.status(400).json({
      error: 'Invalid gift ID'
    })
  }

  if (typeof body.description !== 'string' ||
      !body.description.trim() ||
      body.description.trim().length > 500) {
    return res.status(400).json({
      error: 'Description must contain 1 to 500 characters'
    })
  }

  if (typeof body.url !== 'string' ||
      !body.url.trim() ||
      body.url.trim().length > 4096) {
    return res.status(400).json({
      error: 'A valid product URL is required'
    })
  }

  var productUrl

  try {
    productUrl = new URL(body.url.trim())

    if (!['http:', 'https:'].includes(productUrl.protocol) ||
        !productUrl.hostname ||
        productUrl.username ||
        productUrl.password ||
        productUrl.href.length > 4096) {
      throw new Error('Invalid URL')
    }
  } catch (err) {
    return res.status(400).json({
      error: 'Product URL must be a valid HTTP or HTTPS URL'
    })
  }

  if (typeof body.price !== 'number' ||
      !Number.isFinite(body.price) ||
      body.price < 0 ||
      body.price > 99999999.99 ||
      Math.abs(body.price * 100 -
        Math.round(body.price * 100)) > 0.000001) {
    return res.status(400).json({
      error: 'Price must be a valid non-negative amount with up to two decimal places'
    })
  }

  if (body.mustHave !== undefined &&
      typeof body.mustHave !== 'boolean') {
    return res.status(400).json({
      error: 'Must Have must be true or false'
    })
  }

  var imageUrl = null
  var size = null
  var color = null

  if (body.imageUrl !== undefined && body.imageUrl !== null) {
    if (typeof body.imageUrl !== 'string' ||
        body.imageUrl.trim().length > 4096) {
      return res.status(400).json({
        error: 'Image URL must contain no more than 4096 characters'
      })
    }

    if (body.imageUrl.trim()) {
      try {
        var parsedImage = new URL(body.imageUrl.trim())
        var hostname = parsedImage.hostname.toLowerCase()

        if (hostname.startsWith('[') &&
            hostname.endsWith(']')) {
          hostname = hostname.slice(1, -1)
        }

        while (hostname.endsWith('.')) {
          hostname = hostname.slice(0, -1)
        }

        if (parsedImage.protocol !== 'https:' ||
            parsedImage.username ||
            parsedImage.password ||
            (parsedImage.port && parsedImage.port !== '443') ||
            parsedImage.href.length > 4096 ||
            require('ipaddr.js').isValid(hostname) ||
            !hostname.includes('.') ||
            hostname.endsWith('.localhost') ||
            hostname.endsWith('.local') ||
            hostname.endsWith('.internal')) {
          throw new Error('Invalid image URL')
        }

        imageUrl = parsedImage.href
      } catch (err) {
        return res.status(400).json({
          error: 'Image URL must be a valid public HTTPS URL'
        })
      }
    }
  }

  if (body.size !== undefined && body.size !== null) {
    if (typeof body.size !== 'string' ||
        body.size.trim().length > 100) {
      return res.status(400).json({
        error: 'Size must contain no more than 100 characters'
      })
    }

    size = body.size.trim() || null
  }

  if (body.color !== undefined && body.color !== null) {
    if (typeof body.color !== 'string' ||
        body.color.trim().length > 150) {
      return res.status(400).json({
        error: 'Color must contain no more than 150 characters'
      })
    }

    color = body.color.trim() || null
  }

  var description = body.description.trim()
  var url = productUrl.href
  var price = body.price.toFixed(2)
  var year = new Date().getFullYear()
  var yearStart = year + '-01-01 00:00:00'
  var nextYearStart = (year + 1) + '-01-01 00:00:00'

  pool.getConnection(function (err, connection) {
    if (err) {
      console.error('Edit gift connection error:', err.code)
      return res.status(503).json({
        error: 'Database service unavailable'
      })
    }

    function rollback(error, status, message) {
      if (error) {
        console.error('Edit gift transaction error:', error.code)
      }

      connection.rollback(function (rollbackError) {
        if (rollbackError) {
          connection.destroy()
        } else {
          connection.release()
        }

        res.status(status || 500).json({
          error: message || 'Unable to edit gift'
        })
      })
    }

    connection.beginTransaction(function (transactionError) {
      if (transactionError) {
        connection.destroy()
        return res.status(500).json({
          error: 'Unable to start gift transaction'
        })
      }

      connection.query(
        'SELECT wishes.wishId, wishes.itemId, wishes.mustHave, ' +
        'wishes.createDate, items.imageUrl, items.size, items.color, ' +
        'gift_photos.wishId AS photoWishId ' +
        'FROM wishes INNER JOIN items ON wishes.itemId = items.itemId ' +
        'LEFT JOIN gift_photos ON gift_photos.wishId = wishes.wishId ' +
        'WHERE wishes.wishId = ? AND wishes.userId = ? ' +
        'AND wishes.createDate >= ? ' +
        'AND wishes.createDate < ? FOR UPDATE',
        [wishId, req.mobileUser.userId, yearStart, nextYearStart],
        function (lookupError, rows) {
          if (lookupError) return rollback(lookupError)

          if (!rows.length) {
            return rollback(null, 404, 'Gift not found')
          }

          var existing = rows[0]

          if (body.imageUrl === undefined) {
            imageUrl = existing.imageUrl
          }

          if (body.size === undefined) {
            size = existing.size
          }

          if (body.color === undefined) {
            color = existing.color
          }

          var mustHave = body.mustHave === undefined
            ? Boolean(existing.mustHave)
            : body.mustHave

          connection.query(
            'INSERT INTO items (`desc`, url, price, imageUrl, size, color) VALUES (?, ?, ?, ?, ?, ?)',
            [description, url, price, imageUrl, size, color],
            function (itemError, item) {
              if (itemError) return rollback(itemError)

              connection.query(
                'UPDATE wishes SET itemId = ?, mustHave = ? ' +
                'WHERE wishId = ? AND userId = ?',
                [
                  item.insertId,
                  mustHave ? 1 : 0,
                  wishId,
                  req.mobileUser.userId
                ],
                function (updateError, result) {
                  if (updateError) return rollback(updateError)

                  if (result.affectedRows !== 1) {
                    return rollback(null, 404, 'Gift not found')
                  }

                  connection.query(
                    'DELETE FROM items WHERE itemId = ? ' +
                    'AND NOT EXISTS (' +
                    'SELECT 1 FROM wishes WHERE itemId = ?)',
                    [existing.itemId, existing.itemId],
                    function (cleanupError) {
                      if (cleanupError) return rollback(cleanupError)

                      connection.commit(function (commitError) {
                        if (commitError) return rollback(commitError)

                        connection.release()

                        res.status(200).json({
                          status: 'success',
                          gift: {
                            wishId: Number(wishId),
                            description: description,
                            url: url,
                            price: Number(price),
                            imageUrl: imageUrl,
                            hasPhoto: Boolean(existing.photoWishId),
                            photoUrl: existing.photoWishId
                              ? '/api/v1/gifts/' + wishId + '/photo'
                              : null,
                            size: size,
                            color: color,
                            mustHave: mustHave,
                            createDate: existing.createDate
                          }
                        })
                      })
                    }
                  )
                }
              )
            }
          )
        }
      )
    })
  })
})


router.delete('/me/gifts/:wishId', mobileAuth, function (req, res) {
  var wishId = req.params.wishId

  if (!/^[1-9][0-9]*$/.test(wishId) ||
      Number(wishId) > 2147483647) {
    return res.status(400).json({
      error: 'Invalid gift ID'
    })
  }

  var year = new Date().getFullYear()
  var yearStart = year + '-01-01 00:00:00'
  var nextYearStart = (year + 1) + '-01-01 00:00:00'

  pool.getConnection(function (err, connection) {
    if (err) {
      console.error('Delete gift connection error:', err.code)

      if (res.destroyed) return

      return res.status(503).json({
        error: 'Database service unavailable'
      })
    }

    function rollback(error, status, message) {
      if (error) {
        console.error(
          'Delete gift transaction error:',
          error.code || error.name
        )
      }

      connection.rollback(function (rollbackError) {
        if (rollbackError) {
          connection.destroy()
        } else {
          connection.release()
        }

        if (res.destroyed) return

        res.status(status || 500).json({
          error: message || 'Unable to delete gift'
        })
      })
    }

    connection.beginTransaction(function (transactionError) {
      if (transactionError) {
        connection.destroy()

        if (res.destroyed) return

        return res.status(500).json({
          error: 'Unable to start gift transaction'
        })
      }

      connection.query(
        'SELECT wishId, itemId FROM wishes ' +
        'WHERE wishId = ? AND userId = ? ' +
        'AND createDate >= ? AND createDate < ? FOR UPDATE',
        [
          wishId,
          req.mobileUser.userId,
          yearStart,
          nextYearStart
        ],
        function (lookupError, rows) {
          if (lookupError) return rollback(lookupError)

          if (!rows.length) {
            return rollback(null, 404, 'Gift not found')
          }

          var itemId = rows[0].itemId

          connection.query(
            'SELECT storageKey FROM gift_photos ' +
            'WHERE wishId = ? FOR UPDATE',
            [wishId],
            function (photoError, photos) {
              if (photoError) return rollback(photoError)

              var storageKey = photos.length
                ? photos[0].storageKey
                : null

              connection.query(
                'DELETE FROM wishes ' +
                'WHERE wishId = ? AND userId = ?',
                [wishId, req.mobileUser.userId],
                function (deleteError, result) {
                  if (deleteError) return rollback(deleteError)

                  if (result.affectedRows !== 1) {
                    return rollback(null, 404, 'Gift not found')
                  }

                  connection.query(
                    'DELETE FROM items WHERE itemId = ? ' +
                    'AND NOT EXISTS (' +
                    'SELECT 1 FROM wishes WHERE itemId = ?)',
                    [itemId, itemId],
                    function (cleanupError) {
                      if (cleanupError) {
                        return rollback(cleanupError)
                      }

                      connection.commit(async function (commitError) {
                        if (commitError) {
                          connection.destroy()

                          console.error(
                            'Gift deletion commit uncertain; photo cleanup deferred'
                          )

                          if (res.destroyed) return

                          return res.status(500).json({
                            error: 'Unable to confirm gift deletion'
                          })
                        }

                        connection.release()

                        if (storageKey) {
                          try {
                            await photoStorage.deletePhoto(storageKey)
                          } catch (error) {
                            console.error(
                              'Gift photo cleanup deferred:',
                              error.code || error.name
                            )
                          }
                        }

                        if (res.destroyed) return

                        res.status(200).json({
                          status: 'success',
                          wishId: Number(wishId),
                          deleted: true
                        })
                      })
                    }
                  )
                }
              )
            }
          )
        }
      )
    })
  })
})


router.get('/me/gifts/history', mobileAuth, function (req, res) {
  var currentYear = new Date().getFullYear()
  var currentYearStart = currentYear + '-01-01 00:00:00'
  var requestedYear = req.query.year

  if (requestedYear === undefined) {
    return pool.query(
      'SELECT YEAR(wishes.createDate) AS year, ' +
      'COUNT(*) AS giftCount, ' +
      'COALESCE(SUM(items.price), 0) AS totalValue ' +
      'FROM wishes ' +
      'INNER JOIN items ON wishes.itemId = items.itemId ' +
      'WHERE wishes.userId = ? ' +
      'AND wishes.createDate < ? ' +
      'GROUP BY YEAR(wishes.createDate) ' +
      'ORDER BY year DESC',
      [req.mobileUser.userId, currentYearStart],
      function (err, rows) {
        if (err) {
          console.error('Gift history years error:', err.code)
          return res.status(500).json({
            error: 'Unable to retrieve gift history'
          })
        }

        res.status(200).json({
          status: 'success',
          years: rows.map(function (row) {
            return {
              year: Number(row.year),
              giftCount: Number(row.giftCount),
              totalValue: Number(row.totalValue)
            }
          })
        })
      }
    )
  }

  if (typeof requestedYear !== 'string' ||
      !/^[0-9]{4}$/.test(requestedYear) ||
      Number(requestedYear) < 1000 ||
      Number(requestedYear) >= currentYear) {
    return res.status(400).json({
      error: 'A valid previous calendar year is required'
    })
  }

  var year = Number(requestedYear)
  var yearStart = year + '-01-01 00:00:00'
  var nextYearStart = (year + 1) + '-01-01 00:00:00'

  pool.query(
    'SELECT wishes.wishId, ' +
    'items.`desc` AS description, ' +
    'items.url, items.price, items.imageUrl, items.size, items.color, ' +
    'wishes.mustHave, ' +
    'wishes.createDate, ' +
    'gift_photos.wishId AS photoWishId ' +
    'FROM wishes ' +
    'INNER JOIN items ON wishes.itemId = items.itemId ' +
    'LEFT JOIN gift_photos ON gift_photos.wishId = wishes.wishId ' +
    'WHERE wishes.userId = ? ' +
    'AND wishes.createDate >= ? ' +
    'AND wishes.createDate < ? ' +
    'ORDER BY wishes.createDate DESC, wishes.wishId DESC',
    [req.mobileUser.userId, yearStart, nextYearStart],
    function (err, rows) {
      if (err) {
        console.error('Gift history database error:', err.code)
        return res.status(500).json({
          error: 'Unable to retrieve gift history'
        })
      }

      var gifts = rows.map(function (gift) {
        return {
          wishId: gift.wishId,
          description: gift.description,
          url: typeof gift.url === 'string'
            ? gift.url.trim()
            : '',
          price: Number(gift.price),
          imageUrl: gift.imageUrl,
          hasPhoto: Boolean(gift.photoWishId),
          photoUrl: gift.photoWishId
            ? '/api/v1/gifts/' + gift.wishId + '/photo'
            : null,
          size: gift.size,
          color: gift.color,
          mustHave: Boolean(gift.mustHave),
          createDate: gift.createDate
        }
      })

      var totalCents = gifts.reduce(function (total, gift) {
        return total + Math.round(gift.price * 100)
      }, 0)

      res.status(200).json({
        status: 'success',
        year: year,
        giftCount: gifts.length,
        totalValue: totalCents / 100,
        readOnly: true,
        gifts: gifts
      })
    }
  )
})


var autoFillRateLimit = require('express-rate-limit').rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: function (req) {
    return 'autofill:' + String(req.mobileUser.userId)
  },
  message: {
    error: 'Too many AutoFill requests. Please try again in a few minutes.'
  }
})

router.post('/items/fetch-metadata', mobileAuth, autoFillRateLimit, function (req, res) {
  var url = req.body && req.body.url

  if (typeof url !== 'string' || !url.trim() || url.length > 4096) {
    return res.status(400).json({
      error: 'A valid product URL is required'
    })
  }

  items.fetchItemMetadata(url.trim(), function (err, data) {

    if (!err && (!data || ![
      data.desc,
      data.price,
      data.image,
      data.size,
      data.color
    ].some(value => typeof value === 'string' && value.trim()))) {
      return res.status(422).json({
        error: 'No product information found. Please enter gift details manually.'
      })
    }

    if (err) {
      console.error('Mobile product metadata error:', err.name)
      return res.status(422).json({
        error: 'Unable to retrieve product information'
      })
    }

    res.status(200).json({
      status: 'success',
      desc: data.desc,
      price: data.price,
      image: data.image || '',
      size: data.size || '',
      color: data.color || ''
    })
  })
})


var budgetPlanner = require('../utils/budget-planner')

router.post('/planner/preview', mobileAuth, function (req, res) {
  var body = req.body || {}
  var budgetCents
  var recipientIds

  try {
    budgetCents = budgetPlanner.validateBudget(body.budget)
    recipientIds = budgetPlanner.validateRecipients(
      body.recipientIds,
      req.mobileUser.userId
    )

    if (body.prioritizeMustHave !== undefined &&
        typeof body.prioritizeMustHave !== 'boolean') {
      throw new Error('prioritizeMustHave must be a boolean')
    }
  } catch (err) {
    return res.status(400).json({
      error: err.message
    })
  }

  var year = new Date().getFullYear()
  var yearStart = year + '-01-01 00:00:00'
  var nextYearStart = (year + 1) + '-01-01 00:00:00'

  pool.query(
    'SELECT userId, name, username FROM users ' +
    'WHERE userId IN (?) AND userId <> ? ' +
    'ORDER BY name ASC, userId ASC',
    [recipientIds, req.mobileUser.userId],
    function (err, recipients) {
      if (err) {
        console.error('Planner recipient error:', err.code)
        return res.status(500).json({
          error: 'Unable to retrieve recipients'
        })
      }

      if (recipients.length !== recipientIds.length) {
        return res.status(404).json({
          error: 'One or more recipients were not found'
        })
      }

      pool.query(
        'SELECT wishes.wishId, wishes.userId AS recipientId, ' +
        'items.`desc` AS description, items.url, items.price, ' +
        'items.imageUrl, items.size, items.color, ' +
        'wishes.mustHave, wishes.createDate, ' +
        'gift_photos.wishId AS photoWishId ' +
        'FROM wishes ' +
        'INNER JOIN items ON wishes.itemId = items.itemId ' +
        'LEFT JOIN gift_photos ON gift_photos.wishId = wishes.wishId ' +
        'WHERE wishes.userId IN (?) ' +
        'AND wishes.userId <> ? ' +
        'AND wishes.createDate >= ? ' +
        'AND wishes.createDate < ? ' +
        'AND COALESCE(wishes.purchaseStatus, 0) = 0 ' +
        'ORDER BY wishes.userId ASC, wishes.wishId ASC LIMIT 501',
        [
          recipientIds,
          req.mobileUser.userId,
          yearStart,
          nextYearStart
        ],
        function (giftError, rows) {
          if (giftError) {
            console.error('Planner gift error:', giftError.code)
            return res.status(500).json({
              error: 'Unable to retrieve available gifts'
            })
          }

          if (rows.length > 500) {
            return res.status(422).json({
              error: 'Too many available gifts. Select fewer recipients.'
            })
          }

          pool.query(
            'SELECT items.price FROM wishes ' +
            'INNER JOIN items ON wishes.itemId = items.itemId ' +
            'WHERE wishes.purchasedByUserId = ? ' +
            'AND wishes.purchaseStatus = 1 ' +
            'AND wishes.userId <> ? ' +
            'AND wishes.createDate >= ? ' +
            'AND wishes.createDate < ?',
            [
              req.mobileUser.userId,
              req.mobileUser.userId,
              yearStart,
              nextYearStart
            ],
            function (commitmentError, commitments) {
              if (commitmentError) {
                console.error(
                  'Planner commitment error:',
                  commitmentError.code
                )
                return res.status(500).json({
                  error: 'Unable to calculate existing commitments'
                })
              }

              var committedCents = 0

              try {
                commitments.forEach(function (gift) {
                  committedCents += budgetPlanner.toCents(
                    Number(gift.price)
                  )

                  if (!Number.isSafeInteger(committedCents)) {
                    throw new Error('Invalid commitment total')
                  }
                })
              } catch (err) {
                return res.status(500).json({
                  error: 'Unable to calculate commitment total'
                })
              }

              var remainingCents = Math.max(
                0, budgetCents - committedCents
              )

              var overBudgetCents = Math.max(
                0, committedCents - budgetCents
              )

          var recipientGroups = recipients.map(function (recipient) {
            return {
              userId: recipient.userId,
              name: recipient.name,
              username: recipient.username,
              gifts: rows.filter(function (gift) {
                return gift.recipientId === recipient.userId
              }).map(function (gift) {
                return {
                  wishId: gift.wishId,
                  description: gift.description,
                  url: typeof gift.url === 'string'
                    ? gift.url.trim() : '',
                  price: Number(gift.price),
                  imageUrl: gift.imageUrl,
                  hasPhoto: Boolean(gift.photoWishId),
                  photoUrl: gift.photoWishId
                    ? '/api/v1/gifts/' + gift.wishId + '/photo'
                    : null,
                  size: gift.size,
                  color: gift.color,
                  mustHave: Boolean(gift.mustHave),
                  createDate: gift.createDate
                }
              })
            }
          })

          var recommendations
          var projectedCents

          try {
            recommendations = budgetPlanner.recommendGifts(
              recipientGroups,
              remainingCents,
              body.prioritizeMustHave !== false
            )

            projectedCents = committedCents +
              budgetPlanner.toCents(recommendations.recommendedTotal)

            if (!Number.isSafeInteger(projectedCents)) {
              throw new Error('Invalid projected total')
            }
          } catch (err) {
            console.error('Planner recommendation error:', err.name)
            return res.status(500).json({
              error: 'Unable to generate gift recommendations'
            })
          }

          res.status(200).json({
            status: 'success',
            ...recommendations,
            projectedCommitments: budgetPlanner.fromCents(
              projectedCents
            ),
            year: year,
            currency: 'USD',
            existingPurchaseCount: commitments.length,
            existingCommitments: budgetPlanner.fromCents(
              committedCents
            ),
            remainingBudget: budgetPlanner.fromCents(
              remainingCents
            ),
            overBudget: committedCents > budgetCents,
            overBudgetAmount: budgetPlanner.fromCents(
              overBudgetCents
            ),
            budget: budgetPlanner.fromCents(budgetCents),
            prioritizeMustHave: body.prioritizeMustHave !== false,
            recipientCount: recipients.length,
            availableGiftCount: rows.length,
            recipients: recipientGroups
          })
            }
          )
        }
      )
    }
  )
})


router.post('/planner/purchase', mobileAuth, function (req, res) {
  var body = req.body || {}
  var userId = req.mobileUser.userId
  var budgetCents
  var selected

  try {
    budgetCents = budgetPlanner.validateBudget(body.budget)
    selected = budgetPlanner.validateBatchGifts(body.gifts)
  } catch (err) {
    return res.status(400).json({
      error: err.message
    })
  }

  var year = new Date().getFullYear()
  var yearStart = year + '-01-01 00:00:00'
  var nextYearStart = (year + 1) + '-01-01 00:00:00'

  var wishIds = selected.map(function (gift) {
    return gift.wishId
  })

  function conflict(message) {
    var err = new Error(message)
    err.status = 409
    return err
  }

  withPurchaseTransaction(
    pool,
    userId,
    function (connection, finish) {
      connection.query(
        'SELECT wishes.wishId, wishes.userId, ' +
        'wishes.purchaseStatus, items.price ' +
        'FROM wishes ' +
        'INNER JOIN items ON wishes.itemId = items.itemId ' +
        'WHERE wishes.wishId IN (?) ' +
        'AND wishes.userId <> ? ' +
        'AND wishes.createDate >= ? ' +
        'AND wishes.createDate < ? ' +
        'ORDER BY wishes.wishId ASC FOR UPDATE',
        [wishIds, userId, yearStart, nextYearStart],
        function (err, rows) {
          if (err) {
            return finish(err)
          }

          if (rows.length !== selected.length) {
            return finish(conflict(
              'One or more selected gifts are unavailable'
            ))
          }

          var selectedCents = 0

          try {
            for (var i = 0; i < rows.length; i++) {
              var row = rows[i]

              if (Number(row.purchaseStatus || 0) !== 0 ||
                  row.wishId !== selected[i].wishId) {
                return finish(conflict(
                  'One or more selected gifts are unavailable'
                ))
              }

              var priceCents = budgetPlanner.toCents(
                Number(row.price)
              )

              if (priceCents !== selected[i].expectedCents) {
                return finish(conflict(
                  'Gift prices have changed. Refresh your plan.'
                ))
              }

              selectedCents += priceCents
            }
          } catch (priceError) {
            return finish(priceError)
          }

          connection.query(
            'SELECT items.price FROM wishes ' +
            'INNER JOIN items ON wishes.itemId = items.itemId ' +
            'WHERE wishes.purchasedByUserId = ? ' +
            'AND wishes.purchaseStatus = 1 ' +
            'AND wishes.userId <> ? ' +
            'AND wishes.createDate >= ? ' +
            'AND wishes.createDate < ? FOR UPDATE',
            [userId, userId, yearStart, nextYearStart],
            function (commitmentError, commitments) {
              if (commitmentError) {
                return finish(commitmentError)
              }

              var committedCents = 0

              try {
                commitments.forEach(function (gift) {
                  committedCents += budgetPlanner.toCents(
                    Number(gift.price)
                  )
                })

                if (!Number.isSafeInteger(
                  committedCents + selectedCents
                )) {
                  throw new Error('Invalid purchase total')
                }
              } catch (totalError) {
                return finish(totalError)
              }

              var projectedCents =
                committedCents + selectedCents

              if (projectedCents > budgetCents) {
                return finish(conflict(
                  'Selected gifts exceed your remaining budget'
                ))
              }

              connection.query(
                'UPDATE wishes SET purchaseStatus = 1, ' +
                'purchasedByUserId = ? ' +
                'WHERE wishId IN (?) ' +
                'AND userId <> ? ' +
                'AND createDate >= ? ' +
                'AND createDate < ? ' +
                'AND COALESCE(purchaseStatus, 0) = 0',
                [
                  userId,
                  wishIds,
                  userId,
                  yearStart,
                  nextYearStart
                ],
                function (updateError, result) {
                  if (updateError) {
                    return finish(updateError)
                  }

                  if (result.affectedRows !== selected.length) {
                    return finish(conflict(
                      'Gift availability changed. Refresh your plan.'
                    ))
                  }

                  finish(null, {
                    status: 'success',
                    currency: 'USD',
                    year: year,
                    budget: budgetPlanner.fromCents(budgetCents),
                    purchasedGiftCount: selected.length,
                    purchasedWishIds: wishIds,
                    existingCommitments:
                      budgetPlanner.fromCents(committedCents),
                    purchasedTotal:
                      budgetPlanner.fromCents(selectedCents),
                    totalCommitments:
                      budgetPlanner.fromCents(projectedCents),
                    remainingBudget:
                      budgetPlanner.fromCents(
                        budgetCents - projectedCents
                      )
                  })
                }
              )
            }
          )
        }
      )
    },
    function (err, result) {
      if (err) {
        return handlePurchaseError(
          res,
          err,
          'Unable to confirm gift purchases'
        )
      }

      res.status(200).json(result)
    }
  )
})



var photoUploadRateLimit =
  require('../middleware/photo-upload').photoUploadRateLimit

var protectedPhotoUpload =
  require('../middleware/photo-upload-lifecycle').protectedPhotoUpload

var processPhoto =
  require('../utils/photo-processing').processPhoto

var associatePhoto =
  require('../utils/photo-association').associatePhoto

function verifyPhotoGiftOwnership(req, res, next) {
  var rawWishId = req.params.wishId

  if (
    !/^[1-9][0-9]*$/.test(rawWishId) ||
    Number(rawWishId) > 2147483647
  ) {
    return res.status(400).json({
      error: 'Invalid gift ID'
    })
  }

  var wishId = Number(rawWishId)
  var userId = req.mobileUser.userId
  var year = new Date().getFullYear()
  var yearStart = year + '-01-01 00:00:00'
  var nextYearStart = (year + 1) + '-01-01 00:00:00'

  pool.query(
    'SELECT wishId FROM wishes ' +
    'WHERE wishId = ? AND userId = ? ' +
    'AND createDate >= ? AND createDate < ? LIMIT 1',
    [wishId, userId, yearStart, nextYearStart],
    function (err, rows) {
      if (res.destroyed) return

      if (err) {
        console.error('Photo ownership error:', err.code)

        return res.status(500).json({
          error: 'Unable to verify gift ownership'
        })
      }

      if (!rows.length) {
        return res.status(404).json({
          error: 'Gift not found'
        })
      }

      req.photoWishId = wishId
      next()
    }
  )
}

router.post(
  '/me/gifts/:wishId/photo',
  mobileAuth,
  photoUploadRateLimit,
  verifyPhotoGiftOwnership,
  protectedPhotoUpload(async function (req, res) {
    try {
      var photo = await processPhoto(req.file.buffer)

      if (res.destroyed) return

      var result = await associatePhoto(
        pool,
        req.mobileUser.userId,
        req.photoWishId,
        photo
      )

      if (res.destroyed) return

      res.status(200).json({
        status: 'success',
        ...result
      })

    } catch (error) {
      if (res.destroyed) return

      if (
        error.status === 400 ||
        error.status === 404 ||
        error.status === 413
      ) {
        return res.status(error.status).json({
          error: error.message
        })
      }

      console.error('Photo processing error:', error.name)

      res.status(500).json({
        error: 'Unable to process photo'
      })
    }
  })
)


var removePhoto =
  require('../utils/photo-association').removePhoto

router.delete('/me/gifts/:wishId/photo', mobileAuth, photoUploadRateLimit, async function (req, res) {
  var rawWishId = req.params.wishId

  if (
    !/^[1-9][0-9]*$/.test(rawWishId) ||
    Number(rawWishId) > 2147483647
  ) {
    return res.status(400).json({
      error: 'Invalid gift ID'
    })
  }

  try {
    var result = await removePhoto(
      pool,
      req.mobileUser.userId,
      Number(rawWishId)
    )

    if (res.destroyed) return

    return res.status(200).json({
      status: 'success',
      ...result
    })

  } catch (error) {
    if (res.destroyed) return

    if (error.status === 400 || error.status === 404) {
      return res.status(error.status).json({
        error: error.message
      })
    }

    console.error(
      'Photo deletion error:',
      error.code || error.name
    )

    return res.status(500).json({
      error: 'Unable to remove photo'
    })
  }
})

var photoStorage = require('../utils/photo-storage')

var photoRetrievalRateLimit =
  require('../middleware/photo-retrieval').photoRetrievalRateLimit

router.get('/gifts/:wishId/photo', mobileAuth, photoRetrievalRateLimit, function (req, res) {
  var rawWishId = req.params.wishId

  if (
    !/^[1-9][0-9]*$/.test(rawWishId) ||
    Number(rawWishId) > 2147483647
  ) {
    return res.status(400).json({
      error: 'Invalid gift ID'
    })
  }

  var wishId = Number(rawWishId)
  var userId = req.mobileUser.userId
  var year = new Date().getFullYear()
  var yearStart = year + '-01-01 00:00:00'
  var nextYearStart = (year + 1) + '-01-01 00:00:00'

  function lookupPhoto() {
    return new Promise(function (resolve, reject) {
      pool.query(
        'SELECT gift_photos.storageKey, ' +
        'gift_photos.byteSize ' +
        'FROM gift_photos ' +
        'INNER JOIN wishes ' +
        'ON gift_photos.wishId = wishes.wishId ' +
        'WHERE wishes.wishId = ? ' +
        'AND wishes.createDate < ? ' +
        'AND (wishes.userId = ? ' +
        'OR wishes.createDate >= ?) LIMIT 1',
        [
          wishId,
          nextYearStart,
          userId,
          yearStart
        ],
        function (err, rows) {
          if (err) return reject(err)
          resolve(rows[0])
        }
      )
    })
  }

  async function retrievePhoto() {
    try {
      for (var attempt = 0; attempt < 2; attempt++) {
        var photo = await lookupPhoto()

        if (res.destroyed) return

        if (!photo) {
          return res.status(404).json({
            error: 'Photo not found'
          })
        }

        var buffer

        try {
          buffer = await photoStorage.readPhoto(
            photo.storageKey
          )
        } catch (error) {
          if (error.code === 'ENOENT' && attempt === 0) {
            continue
          }

          throw error
        }

        if (res.destroyed) return

        if (buffer.length !== Number(photo.byteSize)) {
          throw new Error('Stored photograph size mismatch')
        }

        res.setHeader('Content-Type', 'image/jpeg')
        res.setHeader('Content-Length', buffer.length)
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Cache-Control', 'private, no-store')
        res.setHeader('Pragma', 'no-cache')

        return res.status(200).end(buffer)
      }

    } catch (error) {
      if (res.destroyed) return

      console.error(
        'Photo retrieval error:',
        error.code || error.name
      )

      return res.status(500).json({
        error: 'Unable to retrieve photo'
      })
    }
  }

  retrievePhoto()
})

module.exports = router
