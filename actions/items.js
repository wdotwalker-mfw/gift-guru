var mysql = require('mysql')
var dbconfig = require('../config/database')

var pool = mysql.createPool(dbconfig.connection)

// add scraper deps
var fetch = require('node-fetch')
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
  removeWish: function (wishId, done) {
    pool.query('DELETE FROM wishes WHERE wishId = ?', wishId, function (err, wish) {
      if (err) done(err, null, { message: 'Unable to remove wish!' })
      return done(null, true, { message: 'Wish removed.' })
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
    // ensure protocol
    if (!/^https?:\/\//i.test(url)) url = 'http://' + url

    fetch(url, { timeout: 10000 })
      .then(function (res) { return res.text() })
      .then(function (html) {
        var $ = cheerio.load(html)
        var desc = ''
        var price = ''

        // helper: normalize text
        function t (sel) {
          var v = $(sel).first().text() || $(sel).first().attr('content') || ''
          return (v || '').toString().trim()
        }
        // helper: extract currency+number (avoid duplicated concatenated values like "50.5550.55")
        function extractPrice (str) {
          if (!str) return ''
          str = str.replace(/\u00A0/g, ' ').trim()
          // require at least one digit in the match (prevents matching standalone commas/dots)
          var m = str.match(/([$€£¥]?\s*\d[\d\.,]*)/)
          if (!m) return ''
          var p = m[1].trim()
          // strip any non-digit/dot/comma from ends
          p = p.replace(/^[^\d\.,]+/, '').replace(/[^\d\.,]+$/, '')
          // collapse exact repeated halves (e.g. "50.5550.55" -> "50.55")
          var dup = p.match(/^(.+)\1$/)
          if (dup) p = dup[1]
          // remove stray leading/trailing punctuation
          p = p.replace(/^[\.,]+/, '').replace(/[\.,]+$/, '')
          // final safety: if no digit left, return empty
          if (!p.match(/\d/)) return ''
          return p
        }

        // basic fallbacks (meta tags + title)
        var ogTitle = $('meta[property="og:title"]').attr('content') || $('meta[name="twitter:title"]').attr('content')
        var metaDesc = $('meta[name="description"]').attr('content')
        var pageTitle = $('title').text()

        // detect host to apply retailer-specific selectors
        var host = ''
        try { host = new URL(url).hostname.toLowerCase() } catch (e) { host = '' }

        if (host.indexOf('amazon.') !== -1) {
          desc = $('#productTitle').text().trim() || metaDesc || ogTitle || pageTitle || metaDesc || ''
          price = t('#priceblock_ourprice') || t('#priceblock_dealprice') || t('#priceblock_saleprice') ||
                  t('#priceblock_pospromoprice') || t('#newBuyBoxPrice') || t('#tp_price_block_total_price_ww') ||
                  t('[data-asin-price]') || t('[id*="price"]') || $('meta[name="price"]').attr('content') || ''
        } else if (host.indexOf('ebay.') !== -1) {
          desc = $('#itemTitle').text().replace(/^Details about\s*/i, '').trim() || ogTitle || pageTitle || metaDesc || ''
          price = t('#prcIsum') || t('#mm-saleDscPrc') || t('.notranslate') || t('[itemprop=price]') || ''
        } else if (host.indexOf('walmart.') !== -1) {
          desc = $('h1.prod-ProductTitle, h1[itemprop=name]').text().trim() || ogTitle || pageTitle || metaDesc || ''
          // price may be split into characteristic/mantissa or in aria-label
          price = t('span.price-characteristic') && t('span.price-mantissa') ? ('$' + t('span.price-characteristic') + '.' + t('span.price-mantissa')) :
                  t('span[itemprop=price]') || t('.price-characteristic') || t('.price-group') || t('.price') || ''
        } else if (host.indexOf('target.') !== -1) {
          desc = $('h1[data-test="product-title"]').text().trim() || ogTitle || pageTitle || metaDesc || ''
          price = t('span[data-test="product-price"]') || t('[data-test=price]') || t('[data-test="price"]') || t('.h-padding-r-tiny') || ''
        } else if (host.indexOf('bestbuy.') !== -1) {
          desc = $('.sku-title h1').text().trim() || ogTitle || pageTitle || metaDesc || ''
          price = t('.priceView-hero-price .sr-only') || t('.priceView-customer-price span') || t('[itemprop=price]') || ''
        } else if (host.indexOf('etsy.') !== -1) {
          desc = $('h1[data-buy-box-listing-title], h1.single-title, h1[itemprop=name]').text().trim() || ogTitle || pageTitle || metaDesc || ''
          price = t('p[data-buy-box-region] .currency-value') || t('.wt-text-title-03 .currency-value') || t('[data-test="price"]') || t('[itemprop=price]') || ''
        } else {
          // generic attempts
          desc = ogTitle || $('meta[name="twitter:description"]').attr('content') || metaDesc || pageTitle || ''
          price = $('meta[property="product:price:amount"]').attr('content') ||
                  $('meta[itemprop="price"]').attr('content') ||
                  $('[itemprop=price]').attr('content') ||
                  t('[class*="price"]') || t('[id*="price"]') || t('[class*="amount"]') || ''
        }

        // remove leading "Amazon.com" prefix if present
        try {
          if (host.indexOf('amazon.') !== -1 && typeof desc === 'string' && desc) {
            desc = desc.replace(/^Amazon\.com\s*[:\-\—–]?\s*/i, '')
          }
        } catch (e) {
          // no-op on unexpected errors
        }

        // final sanitization/normalize
        if (typeof desc === 'string') desc = desc.replace(/\s+/g, ' ').trim()
        if (typeof price === 'string') price = extractPrice(price)

        return done(null, { desc: (desc || '').toString(), price: (price || '').toString() })
      })
      .catch(function (err) {
        return done(err)
      })
  }
}
