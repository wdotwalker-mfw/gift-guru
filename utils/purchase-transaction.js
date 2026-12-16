'use strict'

function withPurchaseTransaction(pool, userId, operation, done) {
  pool.getConnection(function (err, connection) {
    if (err) {
      return done(err)
    }

    connection.query(
      'SET TRANSACTION ISOLATION LEVEL READ COMMITTED',
      function (isolationError) {
        if (isolationError) {
          connection.destroy()
          return done(isolationError)
        }

        connection.beginTransaction(function (beginError) {
          if (beginError) {
            connection.destroy()
            return done(beginError)
          }

          var finished = false

          function finish(operationError, result) {
            if (finished) {
              return
            }

            finished = true

            if (operationError) {
              return connection.rollback(function (rollbackError) {
                if (rollbackError) {
                  connection.destroy()
                } else {
                  connection.release()
                }

                done(operationError)
              })
            }

            connection.commit(function (commitError) {
              if (commitError) {
                connection.destroy()
                return done(commitError)
              }

              connection.release()
              done(null, result)
            })
          }

          connection.query(
            'SELECT userId FROM users WHERE userId = ? FOR UPDATE',
            [userId],
            function (lockError, rows) {
              if (lockError) {
                return finish(lockError)
              }

              if (rows.length !== 1) {
                var accountError = new Error('Account unavailable')
                accountError.status = 401
                return finish(accountError)
              }

              try {
                operation(connection, finish)
              } catch (operationError) {
                finish(operationError)
              }
            }
          )
        })
      }
    )
  })
}

module.exports = withPurchaseTransaction
