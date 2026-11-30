const mongoose = require("mongoose");

/**
 * Transacciones de MongoDB.
 *
 * Las transacciones solo funcionan en un replica set (o un clúster con mongos, como Atlas).
 * En un mongod "standalone" fallan, así que la primera vez se pregunta al servidor qué es:
 * - replica set → conTransaccion() ejecuta la función dentro de una transacción real
 *   (todo o nada, y si choca con otra transacción MongoDB la reintenta sola).
 * - standalone → se ejecuta sin transacción (session = null) y se avisa una vez por consola.
 *   El carrito sigue siendo seguro porque cada escritura es una operación atómica condicionada.
 */

let soportadas = null;

async function admiteTransacciones() {
  if (soportadas !== null) return soportadas;

  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  soportadas = Boolean(hello.setName) || hello.msg === "isdbgrid";

  if (!soportadas) {
    console.warn(
      "[transacciones] MongoDB está en modo standalone: las operaciones del carrito se ejecutan sin transacción. " +
      "Arranca mongod como replica set para activarlas."
    );
  }
  return soportadas;
}

/**
 * Ejecuta `trabajo(session)` dentro de una transacción.
 * `trabajo` debe pasar la session a cada consulta y puede ejecutarse más de una vez
 * (withTransaction reintenta ante TransientTransactionError), así que no debe tener efectos fuera de la BD.
 */
async function conTransaccion(trabajo) {
  if (!(await admiteTransacciones())) return trabajo(null);

  const session = await mongoose.startSession();
  try {
    let resultado;
    await session.withTransaction(
      async () => {
        resultado = await trabajo(session);
      },
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } }
    );
    return resultado;
  } finally {
    await session.endSession();
  }
}

// Solo para tests: fuerza el modo (true/false) o vuelve a detectarlo (null).
function _forzarSoporte(valor) {
  soportadas = valor;
}

module.exports = { conTransaccion, admiteTransacciones, _forzarSoporte };
