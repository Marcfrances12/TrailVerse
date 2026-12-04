const express = require("express");
const controller = require("../controllers/payments.controller");
const validate = require("../middlewares/validate.middleware");
const { authenticate } = require("../middlewares/auth.middleware");
const { soloRoles } = require("../middlewares/role.middleware");
const { orderIdParamSchema } = require("../validators/orders.validator");

const router = express.Router();

// Pago con Stripe: solo clientes (rol USER).
router.use(authenticate, soloRoles("USER"));

// Las dos son idempotentes por diseño (un único PaymentIntent por pedido con clave fija en Stripe,
// y confirmar reutiliza checkoutService.pagar, que nunca paga dos veces), así que no hace falta
// Idempotency-Key ni guardar el client_secret en la tabla de claves.
router.post("/:id/intent", validate({ params: orderIdParamSchema }), controller.crearIntent);
router.post("/:id/confirm", validate({ params: orderIdParamSchema }), controller.confirmar);

module.exports = router;
