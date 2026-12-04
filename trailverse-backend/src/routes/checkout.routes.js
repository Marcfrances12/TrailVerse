const express = require("express");
const controller = require("../controllers/checkout.controller");
const validate = require("../middlewares/validate.middleware");
const { authenticate } = require("../middlewares/auth.middleware");
const { idempotente } = require("../middlewares/idempotency.middleware");
const { orderIdParamSchema } = require("../validators/orders.validator");
const { stripeActivo } = require("../services/stripe-gateway.service");
const AppError = require("../utils/AppError");

const router = express.Router();

router.use(authenticate);

// Crear el pedido no es idempotente por sí mismo (un doble clic crearía dos pedidos),
// así que la Idempotency-Key es obligatoria. If-Match (versión del carrito) es opcional.
router.post("/", idempotente({ obligatoria: true }), controller.checkout);

// Pagar ya es idempotente por diseño (un pedido pagado no se vuelve a pagar), pero si llega
// la cabecera se respeta para que un reintento devuelva la misma respuesta.
// Pago simulado: solo existe si Stripe NO está configurado. Con Stripe activo, pagar sin pasar por
// Stripe sería confirmar un pedido sin cobrarlo, así que se rechaza.
function soloSinStripe(req, res, next) {
  if (!stripeActivo()) return next();
  const error = AppError.conflict("Los pedidos se pagan con tarjeta a través de Stripe");
  error.codigo = "SIMULATED_PAYMENT_DISABLED";
  return next(error);
}

router.post("/orders/:id/pay", soloSinStripe, validate({ params: orderIdParamSchema }), idempotente(), controller.pagar);

module.exports = router;
