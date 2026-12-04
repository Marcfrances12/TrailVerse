const Stripe = require("stripe");
const ordersRepo = require("../repos/orders.repo");

/**
 * Pasarela Stripe: lo único que hace es hablar con Stripe. No decide ningún estado de negocio
 * (eso es de checkout.service / order-expiration.service).
 *
 * Idempotencia con Stripe: cada operación que crea algo usa una clave FIJA por pedido, así un
 * reintento, un doble clic o dos procesos a la vez reciben siempre el mismo objeto de Stripe:
 * - PaymentIntent: order_<id>_pi     → un único PaymentIntent por pedido.
 * - Devolución:    order_<id>_refund → nunca se devuelve dos veces.
 */

let cliente = null;

const stripeActivo = () => Boolean(process.env.STRIPE_SECRET_KEY);

function stripe() {
  if (!cliente) cliente = new Stripe(process.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2, timeout: 20000 });
  return cliente;
}

// Solo para tests: sustituye el cliente de Stripe (null → vuelve a crear el real).
function _setCliente(falso) {
  cliente = falso;
}

// Los importes del pedido están en euros; Stripe trabaja en céntimos.
const aCentimos = (importe) => Math.round(importe * 100);

const claveIntent = (orderId) => `order_${orderId}_pi`;
const claveReembolso = (orderId) => `order_${orderId}_refund`;

// Estados en los que el PaymentIntent todavía se puede cancelar (aún no se ha cobrado).
const CANCELABLES = ["requires_payment_method", "requires_confirmation", "requires_action", "requires_capture"];

/** Crea el PaymentIntent del pedido (o devuelve el mismo si ya se creó con esa clave). */
async function crearIntent({ orderId, userId, amount, currency }) {
  return stripe().paymentIntents.create(
    {
      amount: aCentimos(amount),
      currency: String(currency).toLowerCase(),
      // Los métodos de pago se gestionan desde el Dashboard. Sin redirecciones: se cobra con tarjeta en la página.
      automatic_payment_methods: { enabled: true, allow_redirects: "never" },
      description: `TrailVerse - pedido ${orderId}`,
      metadata: { orderId: String(orderId), userId: String(userId) }
    },
    { idempotencyKey: claveIntent(orderId) }
  );
}

const recuperarIntent = async (paymentIntentId) => stripe().paymentIntents.retrieve(paymentIntentId);

/**
 * Comprueba que el PaymentIntent es exactamente el del pedido: mismo id guardado, mismo pedido,
 * mismo importe y moneda. Devuelve el motivo si no cuadra (null si todo bien).
 */
function motivoIntentNoValido(intent, { orderId, amount, currency, paymentIntentId }) {
  if (!intent || intent.id !== paymentIntentId) return "El PaymentIntent no corresponde al pago";
  if (intent.metadata?.orderId !== String(orderId)) return "El PaymentIntent es de otro pedido";
  if (intent.amount !== aCentimos(amount)) return "El importe del PaymentIntent no coincide con el pedido";
  if (intent.currency !== String(currency).toLowerCase()) return "La moneda del PaymentIntent no coincide con el pedido";
  return null;
}

/** Devuelve el dinero de un PaymentIntent cobrado. Idempotente (misma clave por pedido). */
async function reembolsar(orderId, paymentIntentId) {
  let reembolso;
  try {
    reembolso = await stripe().refunds.create(
      { payment_intent: paymentIntentId, reason: "requested_by_customer", metadata: { orderId: String(orderId) } },
      { idempotencyKey: claveReembolso(orderId) }
    );
  } catch (error) {
    // Ya estaba devuelto (por otra vía): no es un error.
    if (error?.code === "charge_already_refunded") return null;
    throw error;
  }
  await ordersRepo.registrarReembolso(orderId, reembolso.id, new Date());
  return reembolso;
}

/**
 * Se llama cuando un pedido se cierra (caducado o cancelado) sin pagarse en el backend.
 * - Si el PaymentIntent aún no ha cobrado → se cancela, así ya no se puede pagar.
 * - Si Stripe ya cobró (pago a última hora) → se devuelve el dinero.
 * Nunca lanza: es un efecto secundario del cierre y no debe romperlo.
 */
async function anularPagoDePedido(orderId) {
  if (!stripeActivo()) return null;
  try {
    const [pago] = await ordersRepo.pagosDePedidos([orderId]);
    if (!pago?.stripePaymentIntentId) return null;
    const id = pago.stripePaymentIntentId;

    let intent = await recuperarIntent(id);
    if (CANCELABLES.includes(intent.status)) {
      try {
        return { accion: "cancelado", intent: await stripe().paymentIntents.cancel(id) };
      } catch (error) {
        // Se ha cobrado justo entre la lectura y la cancelación: se vuelve a mirar.
        intent = await recuperarIntent(id);
        if (intent.status !== "succeeded") throw error;
      }
    }
    if (intent.status === "succeeded") {
      return { accion: "reembolsado", reembolso: await reembolsar(orderId, id) };
    }
    // processing: Stripe aún no sabe si cobrará. Lo resolverá el webhook (pendiente) o un reintento.
    if (intent.status === "processing") {
      console.warn(`[stripe] Pedido ${orderId} cerrado con el pago aún en proceso (${id})`);
    }
    return { accion: "nada", intent };
  } catch (error) {
    console.error(`[stripe] No se pudo anular el pago del pedido ${orderId}:`, error.message);
    return null;
  }
}

module.exports = {
  stripeActivo,
  crearIntent,
  recuperarIntent,
  motivoIntentNoValido,
  reembolsar,
  anularPagoDePedido,
  aCentimos,
  claveIntent,
  claveReembolso,
  _setCliente
};
