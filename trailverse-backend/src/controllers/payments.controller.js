const stripePayments = require("../services/stripe-payments.service");

const sinCache = (res) => res.set("Cache-Control", "private, no-store");

// POST /api/payments/:id/intent → crea o reutiliza el PaymentIntent del pedido y devuelve su client_secret.
const crearIntent = async (req, res, next) => {
  try {
    const data = await stripePayments.crearIntent(req.user.id, req.params.id);
    sinCache(res).status(200).json({ ok: true, data });
  } catch (error) { next(error); }
};

// POST /api/payments/:id/confirm → comprueba el cobro en Stripe y confirma el pedido (flujo de pago de siempre).
const confirmar = async (req, res, next) => {
  try {
    const { estado, pedido } = await stripePayments.confirmar(req.user.id, req.params.id);
    if (estado === "processing") {
      return sinCache(res).status(202).json({ ok: true, message: stripePayments.MENSAJES.procesando, data: pedido });
    }
    sinCache(res).status(200).json({ ok: true, message: "Pago completado. Tu reserva está confirmada.", data: pedido });
  } catch (error) { next(error); }
};

module.exports = { crearIntent, confirmar };
