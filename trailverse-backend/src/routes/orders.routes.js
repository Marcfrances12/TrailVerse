const express = require("express");
const controller = require("../controllers/orders.controller");
const validate = require("../middlewares/validate.middleware");
const { authenticate } = require("../middlewares/auth.middleware");
const { orderIdParamSchema, paginaQuerySchema, misPedidosQuerySchema } = require("../validators/orders.validator");

const router = express.Router();

// Siempre los pedidos y billetes del usuario con sesión.
router.use(authenticate);

router.get("/me", validate({ query: misPedidosQuerySchema }), controller.misPedidos);
router.get("/me/tickets", validate({ query: paginaQuerySchema }), controller.misTickets);
router.get("/me/:id", validate({ params: orderIdParamSchema }), controller.miPedido);

module.exports = router;
