const fetch = require('node-fetch')
const https = require('https')
const dns = require('dns')
const ipaddr = require('ipaddr.js')

function isPublicAddress(address) {
  try {
    return ipaddr.process(address).range() === 'unicast'
  } catch (err) {
    return false
  }
}

function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true }, (err, addresses) => {
    if (err) return callback(err)

    if (!addresses.length ||
        addresses.some(entry => !isPublicAddress(entry.address))) {
      return callback(new Error('Unsafe network destination'))
    }

    if (options.all) return callback(null, addresses)

    callback(null, addresses[0].address, addresses[0].family)
  })
}

const agent = new https.Agent({
  lookup: safeLookup,
  keepAlive: false
})

async function safeFetch(input) {
  if (typeof input !== 'string' || input.length > 4096) {
    throw new Error('Invalid URL')
  }

  const url = new URL(
    /^[a-z][a-z0-9+.-]*:/i.test(input)
      ? input
      : 'https://' + input
  )

  if (url.protocol !== 'https:' ||
      url.username || url.password ||
      (url.port && url.port !== '443')) {
    throw new Error('Unsafe URL')
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '')

  if (ipaddr.isValid(hostname)) {
    throw new Error('Direct IP addresses are not allowed')
  }

  const response = await fetch(url.href, {
    agent,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    timeout: 10000,
    size: 2 * 1024 * 1024
  })

  if (!response.ok) {
    throw new Error('Product page unavailable')
  }

  return response
}

module.exports = safeFetch
