const ordersRepo = require("../repos/orders.repo");
const transaccion = require("../utils/transaccion");
const stripeGateway = require("./stripe-gateway.service");

/**
 * Cierre de pedidos pendientes que no se llegan a pagar.
 *
 * Un pedido pending tiene sus plazas reservadas (stock descontado) hasta expiresAt. Si no se paga
 * antes, caduca: pasa a "expired", su pago también, y se devuelven las plazas a cada salida.
 *
 * Se cierra de tres formas, todas con la misma función (cerrarPedido):
 * - Un proceso periódico (iniciarExpiracionAutomatica) que revisa los caducados cada minuto.
 * - Al leer pedidos (cliente o admin), por si el proceso aún no ha pasado.
 * - Al intentar pagar uno caducado.
 *
 * El paso de pending a expired/cancelled es una escritura atómica condicionada: si dos procesos
 * intentan cerrar el mismo pedido (o uno lo paga y otro lo caduca), solo uno gana, y solo ese
 * devuelve las plazas. Así el stock nunca se devuelve dos veces.
 */

const MINUTOS_POR_DEFECTO = 15;
const INTERVALO_POR_DEFECTO_MS = 60 * 1000;
const LOTE = 100;

// Minutos que tiene el cliente para pagar desde que hace el checkout (ORDER_EXPIRATION_MINUTES).
function minutosParaPagar() {
  const valor = Number(process.env.ORDER_EXPIRATION_MINUTES);
  return Number.isFinite(valor) && valor > 0 ? valor : MINUTOS_POR_DEFECTO;
}

const fechaDeCaducidad = (desde = new Date()) => new Date(desde.getTime() + minutosParaPagar() * 60 * 1000);

/**
 * Cierra un pedido pendiente como "expired" (solo si ya ha caducado) o "cancelled".
 * Devuelve el pedido cerrado, o null si ya no estaba pendiente (pagado o cerrado por otro proceso).
 */
async function cerrarPedido(orderId, estado, ahora = new Date()) {
  const cerrado = await transaccion.conTransaccion(async (session) => {
    const cerrado = await ordersRepo.cerrarPedidoPendiente(orderId, estado, ahora, session);
    if (!cerrado) return null;

    if (cerrado.stockReservado) {
      const lineas = await ordersRepo.lineasDePedidos([orderId], session);
      for (const linea of lineas) {
        await ordersRepo.liberarPlazas(linea.departureId, linea.quantity, session);
      }
    }
    await ordersRepo.cerrarPago(orderId, estado, session);
    return cerrado;
  });

  // Si se estaba pagando con Stripe, el PaymentIntent se cancela (o se devuelve el dinero si
  // Stripe llegó a cobrar). Fuera de la transacción: es una llamada externa y nunca lanza.
  if (cerrado) await stripeGateway.anularPagoDePedido(orderId);
  return cerrado;
}

/** Caduca todos los pedidos pendientes cuya fecha ya ha pasado. Devuelve cuántos ha cerrado. */
async function expirarCaducados(ahora = new Date()) {
  let cerrados = 0;
  // Por lotes, para no cargar miles de pedidos de golpe si el servidor ha estado parado.
  for (;;) {
    const pendientes = await ordersRepo.pedidosCaducados(ahora, LOTE);
    if (!pendientes.length) break;

    let cerradosEnLote = 0;
    for (const { _id } of pendientes) {
      try {
        if (await cerrarPedido(_id, "expired", ahora)) cerradosEnLote++;
      } catch (error) {
        console.error(`[caducidad] No se pudo caducar el pedido ${_id}:`, error.message);
      }
    }
    cerrados += cerradosEnLote;
    // Si en un lote completo no se ha podido cerrar ninguno (errores), no se insiste en bucle.
    if (cerradosEnLote === 0 || pendientes.length < LOTE) break;
  }
  return cerrados;
}

let temporizador = null;

/** Arranca la revisión periódica de pedidos caducados (una al arrancar y luego cada intervalo). */
function iniciarExpiracionAutomatica({ intervaloMs = INTERVALO_POR_DEFECTO_MS } = {}) {
  if (temporizador) return temporizador;

  const revisar = async () => {
    try {
      const cerrados = await expirarCaducados();
      if (cerrados) console.log(`[caducidad] ${cerrados} pedido(s) caducado(s): plazas devueltas`);
    } catch (error) {
      console.error("[caducidad] Error revisando pedidos caducados:", error.message);
    }
  };

  void revisar();
  temporizador = setInterval(revisar, intervaloMs);
  temporizador.unref(); // no impide que el proceso termine
  return temporizador;
}

function detenerExpiracionAutomatica() {
  clearInterval(temporizador);
  temporizador = null;
}

module.exports = {
  cerrarPedido,
  expirarCaducados,
  fechaDeCaducidad,
  minutosParaPagar,
  iniciarExpiracionAutomatica,
  detenerExpiracionAutomatica
};
