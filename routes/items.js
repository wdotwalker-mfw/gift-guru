var express = require('express')
var router = express.Router()
var items = require('../actions/items')
const axios = require('axios')
const cheerio = require('cheerio')

router.post('/add', isLoggedIn, (req, res) => {
  const userId = req.user.userId
  if (req.body.description == null) {
    const productDetails = getProductDetails(req.body.url)
    productDetails.price = Number(productDetails.price.replace(/[^0-9.-]+/g, ''))
    var itemData = {
      desc: productDetails.description,
      url: productDetails.url,
      price: productDetails.price
    }
  } else {
    req.body.price = Number(req.body.price.replace(/[^0-9.-]+/g, ''))
    itemData = {
      desc: req.body.description,
      url: req.body.url,
      price: req.body.price
    }
  }
  const mustHave = req.body.mustHave

  items.addWish(userId, itemData, mustHave, function (err, result) {
    if (err) throw err
    req.flash('itemMessage', result)
    res.redirect('/')
  })
})

router.get('/remove/:wishId', isLoggedIn, (req, res) => {
  var wishId = req.params.wishId
  items.removeWish(wishId, req.user.userId, function (err, result) {
    if (err) {
      req.flash('removeItemMessage', 'Unable to remove item.')
      return res.redirect('/')
    }
    req.flash('removeItemMessage', result ? 'Item removed.' : 'Item not found or you do not own it.')
    res.redirect('/')
  })
})

router.get('/purchase/:userId/:wishId', isLoggedIn, (req, res) => {
  var userId = req.params.userId
  var wishId = req.params.wishId
  items.purchaseWish(wishId, req.user.userId, function (err, result) {
    if (err) {
      req.flash('friendsMessage', 'Unable to mark wish as purchased.')
      return res.redirect('/friends/wishes/' + userId)
    }
    req.flash('friendsMessage', result ? 'Wish marked as purchased.' : 'This wish is already marked as purchased.')
    res.redirect('/friends/wishes/' + userId)
  })
})

router.get('/unpurchase/:userId/:wishId', isLoggedIn, (req, res) => {
  var userId = req.params.userId
  var wishId = req.params.wishId
  items.unpurchaseWish(wishId, req.user.userId, function (err, result) {
    if (err) {
      req.flash('friendsMessage', 'Unable to unmark wish as purchased.')
      return res.redirect('/friends/wishes/' + userId)
    }
    req.flash('friendsMessage', result ? 'Wish unmarked as purchased.' : 'Only the person who marked this wish as purchased can unmark it.')
    res.redirect('/friends/wishes/' + userId)
  })
})

module.exports = router

// route middleware to ensure user is logged in
function isLoggedIn (req, res, next) {
  if (req.isAuthenticated()) { return next() }
  res.redirect('/login')
}

async function getProductDetails (url) {
  // Make a GET request to the given URL
  if (url.indexOf(' ') !== -1) {
    url = url.split(/http(s)?/)[1]
  } else {
    let a = document.createElement('a')
    a.href = url
    let domain = a.hostname

    const response = await axios.get(url)

    // Use cheerio to parse the HTML and extract the product price and description
    const $ = cheerio.load(response.data)
    let priceElement = String
    let descElement = String
    switch (domain) {
      case 'amazon.com':
        priceElement = '#priceblock_ourprice'
        descElement = '#productDescription'
        var price = $(priceElement).text()
        var description = $(descElement).text()
        break

      default:
        break
    }
    // Return the product price and description
    return ({ url, price, description })
  }
}
