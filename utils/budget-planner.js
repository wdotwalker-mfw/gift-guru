'use strict'

function toCents(value) {
  if (typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0 ||
      value > 99999999.99) {
    throw new Error('Invalid monetary amount')
  }

  var cents = Math.round(value * 100)

  if (Math.abs(value * 100 - cents) > 0.00001) {
    throw new Error('Monetary amount must have at most two decimal places')
  }

  return cents
}

function fromCents(cents) {
  if (!Number.isSafeInteger(cents)) {
    throw new Error('Invalid cent amount')
  }

  return cents / 100
}

function validateBudget(value) {
  var cents = toCents(value)

  if (cents < 1 || cents > 99999999) {
    throw new Error('Budget must be between $0.01 and $999,999.99')
  }

  return cents
}

function validateRecipients(recipientIds, currentUserId) {
  if (!Array.isArray(recipientIds) ||
      recipientIds.length < 1 ||
      recipientIds.length > 50) {
    throw new Error('Select between 1 and 50 recipients')
  }

  var seen = new Set()

  recipientIds.forEach(function (id) {
    if (!Number.isInteger(id) ||
        id < 1 ||
        id > 2147483647) {
      throw new Error('Invalid recipient ID')
    }

    if (id === Number(currentUserId)) {
      throw new Error('You cannot select yourself')
    }

    if (seen.has(id)) {
      throw new Error('Duplicate recipient ID')
    }

    seen.add(id)
  })

  return recipientIds.slice().sort(function (a, b) {
    return a - b
  })
}


function recommendGifts(recipients, remainingCents, prioritizeMustHave) {
  if (!Number.isSafeInteger(remainingCents) ||
      remainingCents < 0) {
    throw new Error('Invalid remaining budget')
  }

  if (!Array.isArray(recipients) ||
      recipients.length > 50) {
    throw new Error('Too many recipients')
  }

  var candidateCount = recipients.reduce(function (total, recipient) {
    return total + recipient.gifts.length
  }, 0)

  if (candidateCount > 500) {
    throw new Error('Too many available gifts')
  }

  var groups = recipients.map(function (recipient) {
    return {
      userId: recipient.userId,
      name: recipient.name,
      selected: [],
      candidates: recipient.gifts.map(function (gift) {
        return {
          gift: gift,
          cents: toCents(gift.price)
        }
      }).filter(function (candidate) {
        return candidate.cents > 0
      }).sort(function (a, b) {
        return a.cents - b.cents ||
          a.gift.wishId - b.gift.wishId
      })
    }
  })

  var available = remainingCents
  var selectedIds = new Set()

  function select(group, candidate) {
    group.selected.push(candidate)
    selectedIds.add(candidate.gift.wishId)
    available -= candidate.cents
  }

  // Stage 1: maximize initial recipient coverage.
  var coverage = groups.filter(function (group) {
    return group.candidates.length > 0
  }).sort(function (a, b) {
    return a.candidates[0].cents -
      b.candidates[0].cents ||
      a.userId - b.userId
  })

  coverage.forEach(function (group) {
    var candidate = group.candidates[0]

    if (candidate.cents <= available) {
      select(group, candidate)
    }
  })

  // Stage 2: upgrade initial gifts to Must Have gifts.
  if (prioritizeMustHave) {
    var upgrades = []

    groups.forEach(function (group) {
      if (!group.selected.length ||
          group.selected[0].gift.mustHave) {
        return
      }

      var replacement = group.candidates.find(function (candidate) {
        return candidate.gift.mustHave
      })

      if (replacement) {
        upgrades.push({
          group: group,
          replacement: replacement,
          extra: replacement.cents -
            group.selected[0].cents
        })
      }
    })

    upgrades.sort(function (a, b) {
      return a.extra - b.extra ||
        a.group.userId - b.group.userId
    })

    upgrades.forEach(function (upgrade) {
      if (upgrade.extra <= available) {
        var previous = upgrade.group.selected.pop()

        selectedIds.delete(previous.gift.wishId)
        available += previous.cents

        select(upgrade.group, upgrade.replacement)
      }
    })
  }

  // Stage 3: distribute additional affordable gifts.
  while (selectedIds.size < 100) {
    var options = []

    groups.forEach(function (group) {
      group.candidates.forEach(function (candidate) {
        if (!selectedIds.has(candidate.gift.wishId) &&
            candidate.cents <= available) {
          options.push({
            group: group,
            candidate: candidate
          })
        }
      })
    })

    if (!options.length) {
      break
    }

    options.sort(function (a, b) {
      var aMust = prioritizeMustHave &&
        a.candidate.gift.mustHave ? 1 : 0

      var bMust = prioritizeMustHave &&
        b.candidate.gift.mustHave ? 1 : 0

      return a.group.selected.length -
        b.group.selected.length ||
        bMust - aMust ||
        a.candidate.cents - b.candidate.cents ||
        a.group.userId - b.group.userId ||
        a.candidate.gift.wishId -
        b.candidate.gift.wishId
    })

    select(options[0].group, options[0].candidate)
  }

  var recommendations = []

  groups.forEach(function (group) {
    group.selected.forEach(function (candidate) {
      recommendations.push({
        ...candidate.gift,
        recipientId: group.userId,
        recipientName: group.name
      })
    })
  })

  return {
    recommendedGifts: recommendations,
    recommendedGiftCount: recommendations.length,
    recommendedTotal: fromCents(
      remainingCents - available
    ),
    remainingAfterRecommendations: fromCents(available),
    recipientsCovered: groups.filter(function (group) {
      return group.selected.length > 0
    }).length,
    recipientCount: groups.length,
    uncoveredRecipients: groups.filter(function (group) {
      return group.selected.length === 0
    }).map(function (group) {
      return {
        userId: group.userId,
        name: group.name
      }
    })
  }
}


function validateBatchGifts(gifts) {
  if (!Array.isArray(gifts) ||
      gifts.length < 1 ||
      gifts.length > 100) {
    throw new Error('Select between 1 and 100 gifts')
  }

  var seen = new Set()

  return gifts.map(function (gift) {
    if (!gift ||
        typeof gift !== 'object' ||
        Array.isArray(gift)) {
      throw new Error('Invalid gift selection')
    }

    if (!Number.isInteger(gift.wishId) ||
        gift.wishId < 1 ||
        gift.wishId > 2147483647) {
      throw new Error('Invalid gift ID')
    }

    if (seen.has(gift.wishId)) {
      throw new Error('Duplicate gift ID')
    }

    seen.add(gift.wishId)

    var expectedCents = toCents(gift.expectedPrice)

    if (expectedCents < 1) {
      throw new Error('Gift price must be greater than zero')
    }

    return {
      wishId: gift.wishId,
      expectedCents: expectedCents
    }
  }).sort(function (a, b) {
    return a.wishId - b.wishId
  })
}

module.exports = {
  toCents: toCents,
  fromCents: fromCents,
  validateBudget: validateBudget,
  validateRecipients: validateRecipients,
  recommendGifts: recommendGifts,
  validateBatchGifts: validateBatchGifts
}
