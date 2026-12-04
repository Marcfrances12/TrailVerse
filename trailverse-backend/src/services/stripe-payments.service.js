const ordersRepo = require("../repos/orders.repo");
const checkoutService = require("./checkout.service");
const ordersService = require("./orders.service");
const expiracion = require("./order-expiration.service");
const gateway = require("./stripe-gateway.service");
const AppError = require("../utils/AppError");
const { validarConZod } = require("../utils/validar");
const { orderIdParamSchema } = require("../validators/orders.validator");

/**
 * Stripe como capa de pago del checkout que ya existe.
 *
 *   1. POST /api/payments/:id/intent  → crea (o reutiliza) el PaymentIntent y da el client_secret.
 *   2. El navegador cobra con Stripe.js (confirmCardPayment).
 *   3. POST /api/payments/:id/confirm → el backend pregunta a Stripe y, SOLO si Stripe dice
 *      "succeeded" y el intent cuadra con el pedido, ejecuta el pago de siempre: checkoutService.pagar().
 *
 * Aquí no se decide ningún estado: pending → paid, billete, caducidad, cancelación… lo hace
 * checkoutService.pagar() / order-expiration.service, igual que con el pago simulado.
 * Stripe y el frontend nunca son la fuente de verdad: solo se usa Stripe para saber si se cobró.
 */

const MENSAJES = {
  noConfigurado: "Los pagos con tarjeta no están disponibles ahora mismo",
  yaPagado: "Este pedido ya está pagado",
  sinIntent: "Este pedido aún no tiene un pago iniciado",
  intentNoValido: "El pago de Stripe no corresponde a este pedido",
  intentCancelado: "El pago de este pedido se canceló. Vuelve a reservar las plazas.",
  noCompletado: "El pago no se ha completado. Revisa los datos de la tarjeta e inténtalo de nuevo.",
  procesando: "Tu banco aún está procesando el pago. Te avisaremos en cuanto se confirme.",
  reembolsado: "El pago llegó cuando el pedido ya no se podía confirmar, así que te hemos devuelto el dinero."
};

function conflicto(mensaje, codigo, details = null) {
  const error = AppError.conflict(mensaje);
  error.codigo = codigo;
  if (details) error.details = details;
  return error;
}

function asegurarConfigurado() {
  if (!gateway.stripeActivo()) {
    const error = new AppError(MENSAJES.noConfigurado, 503);
    error.codigo = "PAYMENTS_UNAVAILABLE";
    throw error;
  }
}

async function cargarPedidoYPago(userId, orderId) {
  const id = validarConZod(orderIdParamSchema, { id: orderId }, "params").id;
  const pedido = await ordersRepo.pedidoDeUsuario(id, userId);
  if (!pedido) throw AppError.notFound(ordersService.MENSAJE_NO_ENCONTRADO);
  const [pago] = await ordersRepo.pagosDePedidos([id]);
  return { id, pedido, pago };
}

// Mismos errores (y códigos) que el pago de siempre para un pedido que ya no está pendiente.
function errorSiNoPendiente(pedido) {
  const M = checkoutService.MENSAJES;
  if (pedido.status === "paid") return conflicto(MENSAJES.yaPagado, "ORDER_ALREADY_PAID");
  if (pedido.status === "expired") return conflicto(M.yaCaducado, "ORDER_EXPIRED");
  if (pedido.status === "cancelled") return conflicto(M.cancelado, "ORDER_CANCELLED");
  if (pedido.status !== "pending") return AppError.conflict(M.noPagable);
  return null;
}

function validarIntent(intent, pedido, pago) {
  const motivo = gateway.motivoIntentNoValido(intent, {
    orderId: pedido._id,
    amount: pedido.amount,
    currency: pedido.currency,
    paymentIntentId: pago.stripePaymentIntentId
  });
  if (motivo) {
    console.error(`[stripe] PaymentIntent no válido para el pedido ${pedido._id}: ${motivo}`);
    throw conflicto(MENSAJES.intentNoValido, "PAYMENT_INTENT_MISMATCH");
  }
}

const respuestaIntent = (intent) => ({
  clientSecret: intent.client_secret,
  paymentIntentId: intent.id,
  status: intent.status
});

/**
 * Crea el PaymentIntent del pedido, o reutiliza el que ya tiene. Nunca hay dos por pedido:
 * - Clave de idempotencia fija en Stripe (order_<id>_pi): dos peticiones a la vez → el mismo intent.
 * - Se guarda con una escritura condicionada (solo si el pago aún no tiene intent).
 * El importe es el del pedido (ya calculado en el checkout): aquí no se recalcula nada.
 */
async function crearIntent(userId, orderId) {
  asegurarConfigurado();
  const { id, pedido, pago } = await cargarPedidoYPago(userId, orderId);

  const noPendiente = errorSiNoPendiente(pedido);
  if (noPendiente) throw noPendiente;

  // Caducado pero aún sin cerrar: se cierra como siempre (devuelve las plazas) y no se cobra.
  if (pedido.expiresAt && new Date(pedido.expiresAt) <= new Date()) {
    await expiracion.cerrarPedido(id, "expired");
    throw conflicto(checkoutService.MENSAJES.caducado, "ORDER_EXPIRED");
  }

  if (!pago || pago.status !== "pending" || pago.amount !== pedido.amount) {
    throw conflicto(checkoutService.MENSAJES.pagoNoValido, "PAYMENT_INVALID");
  }

  // Ya tiene intent: se reutiliza tal cual.
  if (pago.stripePaymentIntentId) {
    const intent = await gateway.recuperarIntent(pago.stripePaymentIntentId);
    validarIntent(intent, pedido, pago);
    if (intent.status === "canceled") throw conflicto(MENSAJES.intentCancelado, "PAYMENT_CANCELLED");
    return respuestaIntent(intent);
  }

  const intent = await gateway.crearIntent({
    orderId: id,
    userId,
    amount: pedido.amount,
    currency: pedido.currency
  });

  const guardado = await ordersRepo.asignarPaymentIntent(id, intent.id, gateway.claveIntent(id));
  if (!guardado) {
    // Otra petición lo guardó antes (con la misma clave Stripe devuelve el mismo intent) o el
    // pago se cerró mientras tanto (caducado/cancelado): entonces se anula el intent.
    const [actual] = await ordersRepo.pagosDePedidos([id]);
    if (actual?.stripePaymentIntentId !== intent.id) {
      await gateway.anularPagoDePedido(id);
      throw conflicto(checkoutService.MENSAJES.noPagable, "ORDER_NOT_PAYABLE");
    }
  }

  return respuestaIntent(intent);
}

/**
 * Confirma el pago: pregunta a Stripe y, solo si el intent está "succeeded" y cuadra con el pedido,
 * ejecuta el flujo de pago existente (checkoutService.pagar). Es idempotente y seguro ante
 * doble clic, reintentos y carreras porque pagar() ya lo es (paso atómico pending → paid y
 * billete único por pedido); Stripe solo se consulta, nunca se le pide cobrar desde aquí.
 *
 * Devuelve { estado: "paid", pedido } o { estado: "processing", pedido }.
 * Si Stripe cobró pero el pedido ya no se puede pagar (caducó o se canceló), se devuelve el dinero.
 */
async function confirmar(userId, orderId) {
  asegurarConfigurado();
  const { id, pedido, pago } = await cargarPedidoYPago(userId, orderId);

  // Ya pagado (doble clic, reintento, refresco): misma respuesta, sin volver a Stripe.
  if (pedido.status === "paid") {
    return { estado: "paid", pedido: await ordersService.getPedidoDeUsuario(userId, id) };
  }
  if (!pago?.stripePaymentIntentId) throw conflicto(MENSAJES.sinIntent, "PAYMENT_INTENT_MISSING");

  const intent = await gateway.recuperarIntent(pago.stripePaymentIntentId);
  validarIntent(intent, pedido, pago);

  if (intent.status === "processing") {
    return { estado: "processing", pedido: await ordersService.getPedidoDeUsuario(userId, id) };
  }
  if (intent.status === "canceled") throw conflicto(MENSAJES.intentCancelado, "PAYMENT_CANCELLED");
  if (intent.status !== "succeeded") {
    throw conflicto(MENSAJES.noCompletado, "PAYMENT_NOT_COMPLETED", [{ campo: "status", mensaje: intent.status }]);
  }

  // Stripe ha cobrado. A partir de aquí manda el backend.
  if (pedido.status === "expired" || pedido.status === "cancelled") {
    await gateway.reembolsar(id, intent.id);
    throw conflicto(MENSAJES.reembolsado, pedido.status === "expired" ? "ORDER_EXPIRED" : "ORDER_CANCELLED");
  }

  try {
    const pagado = await checkoutService.pagar(userId, id);
    return { estado: "paid", pedido: pagado };
  } catch (error) {
    // pagar() ha cerrado el pedido (caducado o salida no disponible) y ha devuelto las plazas:
    // el cobro de Stripe no tiene reserva detrás, así que se devuelve el dinero.
    if (error?.codigo === "ORDER_EXPIRED" || error?.codigo === "ORDER_CANCELLED") {
      await gateway.reembolsar(id, intent.id);
      throw conflicto(`${error.message} ${MENSAJES.reembolsado}`, error.codigo, error.details);
    }
    throw error;
  }
}

module.exports = { crearIntent, confirmar, MENSAJES };
