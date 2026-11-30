const express = require("express");
const controller = require("../controllers/cart.controller");
const validate = require("../middlewares/validate.middleware");
const { authenticate } = require("../middlewares/auth.middleware");
const { idempotente } = require("../middlewares/idempotency.middleware");
const {
  departureParamSchema,
  anadirItemSchema,
  actualizarItemSchema
} = require("../validators/cart.validator");

const router = express.Router();

// El carrito siempre es el del usuario con sesión.
router.use(authenticate);

router.get("/", controller.getCarrito);

// POST suma plazas: repetirlo lo sumaría dos veces, así que la Idempotency-Key es obligatoria.
router.post(
  "/items",
  validate({ body: anadirItemSchema }),
  idempotente({ obligatoria: true }),
  controller.anadirItem
);

// PATCH y DELETE ya son idempotentes por diseño (fijan un valor / quitan), pero si llega
// la cabecera también se respeta, para que un reintento devuelva exactamente la misma respuesta.
router.patch(
  "/items/:departureId",
  validate({ params: departureParamSchema, body: actualizarItemSchema }),
  idempotente(),
  controller.actualizarItem
);
router.delete("/items/:departureId", validate({ params: departureParamSchema }), idempotente(), controller.quitarItem);
router.delete("/", idempotente(), controller.vaciar);

module.exports = router;
