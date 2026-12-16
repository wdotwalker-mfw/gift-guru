var mysql = require('mysql')
var dbconfig = require('../config/database')

var pool = mysql.createPool(dbconfig.connection)
var photoStorage = require('../utils/photo-storage')

// add scraper deps
var safeFetch = require('../config/safe-fetch')
var cheerio = require('cheerio')

function yearStart (year) {
  return year + '-01-01 00:00:00'
}

module.exports = {
  getWishList: function (userId, done) {
    var wishListQuery = 'SELECT items.desc, items.url, items.price, wishes.wishId, wishes.userId, wishes.purchasedByUserId, IF(wishes.mustHave, TRUE, null) mustHave,  IF(wishes.purchaseStatus, TRUE, null) purchaseStatus, wishes.createDate FROM wishes INNER JOIN items ON wishes.itemId = items.itemId WHERE wishes.createDate >= ? AND wishes.userId = ? ORDER BY ?? DESC, ?? DESC'

    pool.query(wishListQuery, [yearStart(new Date().getFullYear()), userId, 'wishes.createDate', 'wishes.purchaseStatus'], function (err, wishes) {
      if (err) return done(err)
      return done(null, wishes)
    })
  },
  getWishListHistory: function (userId, done) {
    var currentYear = new Date().getFullYear()
    var previousYearStart = currentYear - 1 + '-01-01 00:00:00'
    var currentYearStart = currentYear + '-01-01 00:00:00'
    var wishListQuery = 'SELECT items.desc, items.url, items.price, wishes.wishId, wishes.userId, wishes.purchasedByUserId, IF(wishes.mustHave, TRUE, null) mustHave,  IF(wishes.purchaseStatus, TRUE, null) purchaseStatus, wishes.createDate FROM wishes INNER JOIN items ON wishes.itemId = items.itemId WHERE wishes.createDate >= ? AND wishes.createDate < ? AND wishes.userId = ? ORDER BY ?? DESC, ?? DESC'

    pool.query(wishListQuery, [previousYearStart, currentYearStart, userId, 'wishes.createDate', 'wishes.purchaseStatus'], function (err, oldWishes) {
      if (err) return done(err)
      return done(null, oldWishes)
    })
  },
  addWish: function (userId, itemData, mustHave, done) {
    pool.query('INSERT INTO items SET ?', itemData, function (err, item) {
      if (err) return done(err, null, { message: 'Unable to add item!' })

      var wishData = {
        itemId: item.insertId,
        userId: userId,
        mustHave: mustHave
      }

      pool.query('INSERT INTO wishes SET ?', wishData, function (err, wish) {
        if (err) return done(err, null, { message: 'Unable to add wish!' })
        return done(null, true, { message: 'Wish Added!' })
      })
    })
  },
  removeWish: function (wishId, userId, done) {
    if (
      !/^[1-9][0-9]*$/.test(String(wishId)) ||
      Number(wishId) > 2147483647 ||
      !/^[1-9][0-9]*$/.test(String(userId)) ||
      Number(userId) > 2147483647
    ) {
      return done(null, false)
    }

    var year = new Date().getFullYear()

    pool.getConnection(function (err, connection) {
      if (err) return done(err)

      function rollback(error, result) {
        connection.rollback(function (rollbackError) {
          if (rollbackError) {
            connection.destroy()
          } else {
            connection.release()
          }

          return done(error || rollbackError || null, result)
        })
      }

      connection.beginTransaction(function (transactionError) {
        if (transactionError) {
          connection.destroy()
          return done(transactionError)
        }

        connection.query(
          'SELECT wishId FROM wishes ' +
          'WHERE wishId = ? AND userId = ? ' +
          'AND createDate >= ? AND createDate < ? FOR UPDATE',
          [
            wishId,
            userId,
            yearStart(year),
            yearStart(year + 1)
          ],
          function (lookupError, rows) {
            if (lookupError) return rollback(lookupError)

            if (rows.length !== 1) {
              return rollback(null, false)
            }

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
                  [wishId, userId],
                  function (deleteError, result) {
                    if (deleteError) {
                      return rollback(deleteError)
                    }

                    if (result.affectedRows !== 1) {
                      return rollback(null, false)
                    }

                    connection.commit(async function (commitError) {
                      if (commitError) {
                        connection.destroy()

                        console.error(
                          'Website gift deletion commit uncertain; photo cleanup deferred'
                        )

                        return done(commitError)
                      }

                      connection.release()

                      if (storageKey) {
                        try {
                          await photoStorage.deletePhoto(storageKey)
                        } catch (error) {
                          console.error(
                            'Website photo cleanup deferred:',
                            error.code || error.name
                          )
                        }
                      }

                      return done(null, true)
                    })
                  }
                )
              }
            )
          }
        )
      })
    })
  },
  purchaseWish: function (wishId, purchasedByUserId, done) {
    pool.query('UPDATE wishes SET purchaseStatus = 1, purchasedByUserId = ? WHERE wishId = ? AND COALESCE(purchaseStatus, 0) = 0', [purchasedByUserId, wishId], function (err, result) {
      if (err) return done(err)
      return done(null, result.affectedRows > 0)
    })
  },
  unpurchaseWish: function (wishId, purchasedByUserId, done) {
    pool.query('UPDATE wishes SET purchaseStatus = 0, purchasedByUserId = NULL WHERE wishId = ? AND purchasedByUserId = ?', [wishId, purchasedByUserId], function (err, result) {
      if (err) return done(err)
      return done(null, result.affectedRows > 0)
    })
  },

  // new: fetch metadata from a URL (description + price heuristics)
  fetchItemMetadata: function (url, done) {
    if (!url) return done(new Error('No URL provided'))

    safeFetch(url)
      .then(function (res) {
        if (res.url) {
          url = res.url
        } else {
          url = new URL(
            /^[a-z][a-z0-9+.-]*:/i.test(url.trim())
              ? url.trim()
              : 'https://' + url.trim()
          ).href
        }

        return res.text()
      })
      .then(function (html) {
        var $ = cheerio.load(html)
        var desc = ''
        var price = ''
        var image = ''
        var size = ''
        var color = ''
        var products = []

        function t (sel) {
          var v = $(sel).first().text() ||
            $(sel).first().attr('content') || ''
          return (v || '').toString().trim()
        }

        function validImage (value) {
          if (typeof value !== 'string' || !value.trim()) return ''

          try {
            var parsed = new URL(value, url)

            if (parsed.protocol !== 'https:' ||
                parsed.username || parsed.password ||
                (parsed.port && parsed.port !== '443')) return ''

            var hostname = parsed.hostname.toLowerCase()

            if (hostname.startsWith('[') &&
                hostname.endsWith(']')) {
              hostname = hostname.slice(1, -1)
            }

            while (hostname.endsWith('.')) {
              hostname = hostname.slice(0, -1)
            }

            if (require('ipaddr.js').isValid(hostname)) return ''

            if (hostname.indexOf('.') === -1 ||
                hostname === 'localhost' ||
                hostname.endsWith('.localhost') ||
                hostname.endsWith('.local') ||
                hostname.endsWith('.internal')) return ''

            if (hostname === 'fls-na.amazon.com' ||
                hostname === 'fls-eu.amazon.com' ||
                hostname === 'fls-fe.amazon.com') return ''

            return parsed.href
          } catch (e) {
            return ''
          }
        }

        function extractPrice (str) {
          if (typeof str !== 'string' &&
              typeof str !== 'number') return ''

          var value = String(str)
            .replace(/\u00A0/g, ' ').trim()

          var match = value.match(
            /^(?:USD\s*|US\$\s*|\$\s*)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?$/i
          )

          if (!match) return ''

          var result = match[1].replace(/,/g, '') +
            (match[2] || '')

          var amount = Number(result)

          if (!Number.isFinite(amount) ||
              amount < 0 ||
              amount > 99999999.99) return ''

          return result
        }

        function readProducts (node) {
          if (!node || typeof node !== 'object') return

          if (Array.isArray(node)) {
            node.forEach(readProducts)
            return
          }

          var type = node['@type']
          var isProduct = type === 'Product' ||
            (Array.isArray(type) && type.indexOf('Product') !== -1)

          if (isProduct) products.push(node)

          if (node['@graph']) readProducts(node['@graph'])
          if (node.itemListElement) readProducts(node.itemListElement)
          if (node.mainEntity) readProducts(node.mainEntity)
        }

        $('script[type="application/ld+json"]').each(function () {
          try {
            readProducts(JSON.parse($(this).html() || ''))
          } catch (e) {
            // Ignore malformed structured data.
          }
        })

        var product = products.length === 1
          ? products[0] : {}
        var ogTitle = $('meta[property="og:title"]').attr('content') ||
          $('meta[name="twitter:title"]').attr('content') || ''

        var metaDesc = $('meta[name="description"]').attr('content') || ''
        var pageTitle = $('title').text()

        var host = ''
        try {
          host = new URL(url).hostname.toLowerCase()
        } catch (e) {}

        var offers = product.offers || []
        if (!Array.isArray(offers)) offers = [offers]

        var offerPrices = []
        var blockedPrice = products.length > 1

        offers.forEach(function (offer) {
          if (!offer || typeof offer !== 'object') {
            blockedPrice = true
            return
          }

          var currency = String(offer.priceCurrency || '')
            .trim().toUpperCase()

          if (currency && currency !== 'USD') {
            blockedPrice = true
            return
          }

          var candidate = extractPrice(offer.price)

          if (candidate === '') {
            blockedPrice = true
            return
          }

          offerPrices.push(candidate)
        })

        var uniquePrices = Array.from(
          new Set(offerPrices.map(Number))
        )

        if (uniquePrices.length > 1) blockedPrice = true

        var structuredPrice =
          !blockedPrice && uniquePrices.length === 1
            ? offerPrices[0] : ''

        var currencies = $(
          'meta[property="product:price:currency"], ' +
          '[itemprop="priceCurrency"]'
        )

        currencies.each(function () {
          var currency = String(
            $(this).attr('content') || $(this).text() || ''
          ).trim().toUpperCase()

          if (currency && currency !== 'USD') {
            blockedPrice = true
          }
        })

        var structuredImage = product.image || ''
        if (Array.isArray(structuredImage)) {
          structuredImage = structuredImage[0] || ''
        }
        if (structuredImage && typeof structuredImage === 'object') {
          structuredImage = structuredImage.url || structuredImage.contentUrl || ''
        }

        desc = product.name || ''
        price = structuredPrice
        image = validImage(structuredImage)

        if (product.size && typeof product.size === 'string') {
          size = product.size
        }

        if (product.color && typeof product.color === 'string') {
          color = product.color
        }

        if (!image) {
          image = validImage(
            $('meta[property="og:image"]').attr('content') ||
            $('meta[name="twitter:image"]').attr('content') || ''
          )
        }

        if (!desc) desc = ogTitle || metaDesc || pageTitle || ''

        if (host.indexOf('amazon.') !== -1) {
          if (!image) {
            image = validImage(
              $('#landingImage').attr('data-old-hires') || ''
            ) || validImage(
              $('#landingImage').attr('src') || ''
            )
          }

          desc = desc || $('#productTitle').text().trim() ||
            metaDesc || ogTitle || pageTitle || ''

          price = price || t('#priceblock_ourprice') ||
            t('#priceblock_dealprice') ||
            t('#priceblock_saleprice') ||
            t('#newBuyBoxPrice') ||
            t('[data-asin-price]') ||
            $('meta[name="price"]').attr('content') || ''

        } else if (host.indexOf('ebay.') !== -1) {
          desc = desc || $('#itemTitle').text()
            .replace(/^Details about\s*/i, '').trim()

          price = price || t('#prcIsum') ||
            t('#mm-saleDscPrc') || t('[itemprop=price]') || ''

        } else if (host.indexOf('walmart.') !== -1) {
          desc = desc || $('h1.prod-ProductTitle, h1[itemprop=name]')
            .text().trim()

          price = price ||
            ($('span.price-characteristic').text() &&
             $('span.price-mantissa').text()
              ? '$' + $('span.price-characteristic').text() +
                '.' + $('span.price-mantissa').text()
              : t('span[itemprop=price]') ||
                t('.price-characteristic') ||
                t('.price-group') || '')

        } else if (host.indexOf('target.') !== -1) {
          desc = desc || $('h1[data-test="product-title"]')
            .text().trim()

          price = price || t('span[data-test="product-price"]') ||
            t('[data-test=price]') || ''

        } else if (host.indexOf('bestbuy.') !== -1) {
          desc = desc || $('.sku-title h1').text().trim()

          price = price || t('.priceView-hero-price .sr-only') ||
            t('.priceView-customer-price span') || ''

        } else if (host.indexOf('etsy.') !== -1) {
          desc = desc || $('h1[data-buy-box-listing-title], h1.single-title')
            .text().trim()

          price = price || t('p[data-buy-box-region] .currency-value') ||
            t('.wt-text-title-03 .currency-value') || ''

        } else {
          price = price ||
            $('meta[property="product:price:amount"]').attr('content') ||
            $('meta[itemprop="price"]').attr('content') ||
            $('[itemprop=price]').attr('content') ||
            ''
        }

        desc = String(desc || '')
          .replace(/\s+/g, ' ').trim()

        price = blockedPrice ? '' : extractPrice(price)

        if (host.indexOf('amazon.') !== -1) {
          desc = desc.replace(/^Amazon\.com\s*[:\-\—–]?\s*/i, '')
        }

        function isVerificationPage (value) {
          var title = String(value || '')
            .replace(/\s+/g, ' ').trim()

          return /^(robot or human\??|access denied|just a moment\.{0,3}|verify (that )?you are human|are you a robot\??|captcha|request blocked|attention required!?)(\s*[-|:]\s*.*)?$/i
            .test(title)
        }

        if (isVerificationPage(pageTitle) ||
            isVerificationPage(ogTitle) ||
            isVerificationPage(desc)) {
          return done(null, {
            desc: '',
            price: '',
            image: '',
            size: '',
            color: ''
          })
        }

        return done(null, {
          desc: desc,
          price: price,
          image: image,
          size: size,
          color: color
        })
      })
      .catch(function (err) {
        return done(err)
      })
  }
}
