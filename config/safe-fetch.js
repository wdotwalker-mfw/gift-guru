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

function validateUrl(url) {
  if (url.href.length > 4096 ||
      url.protocol !== 'https:' ||
      url.username || url.password ||
      (url.port && url.port !== '443')) {
    throw new Error('Unsafe URL')
  }

  let hostname = url.hostname.toLowerCase()

  if (hostname.startsWith('[') &&
      hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1)
  }

  while (hostname.endsWith('.')) {
    hostname = hostname.slice(0, -1)
  }

  if (ipaddr.isValid(hostname)) {
    throw new Error('Direct IP addresses are not allowed')
  }

  if (!hostname.includes('.') ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal')) {
    throw new Error('Unsafe hostname')
  }
}

async function safeFetch(input) {
  if (typeof input !== 'string' ||
      !input.trim() || input.length > 4096) {
    throw new Error('Invalid URL')
  }

  input = input.trim()

  let url = new URL(
    /^[a-z][a-z0-9+.-]*:/i.test(input)
      ? input
      : 'https://' + input
  )

  const signal = AbortSignal.timeout(10000)
  const visited = new Set()
  const redirectStatuses = [301, 302, 303, 307, 308]

  for (let redirects = 0; redirects <= 3; redirects++) {
    validateUrl(url)

    url.hash = ''

    if (visited.has(url.href)) {
      throw new Error('Redirect loop detected')
    }

    visited.add(url.href)

    const response = await fetch(url.href, {
      agent,
      redirect: 'manual',
      signal,
      timeout: 10000,
      size: 2 * 1024 * 1024
    })

    if (redirectStatuses.includes(response.status)) {
      const location = response.headers.get('location')

      if (response.body) response.body.destroy()

      if (!location) {
        throw new Error('Invalid redirect')
      }

      if (redirects === 3) {
        throw new Error('Too many redirects')
      }

      url = new URL(location, url)
      continue
    }

    if (!response.ok) {
      if (response.body) response.body.destroy()
      throw new Error('Product page unavailable')
    }

    return response
  }

  throw new Error('Too many redirects')
}

module.exports = safeFetch
