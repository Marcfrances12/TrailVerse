const checkoutService = require("../services/checkout.service");
const { versionEsperada } = require("./cart.controller");

const sinCache = (res) => res.set("Cache-Control", "private, no-store");

// POST /api/checkout → crea el pedido pendiente de pago a partir del carrito.
const checkout = async (req, res, next) => {
  try {
    const pedido = await checkoutService.checkout(req.user.id, { versionEsperada: versionEsperada(req) });
    sinCache(res).status(201).json({ ok: true, message: "Pedido creado. Falta completar el pago.", data: pedido });
  } catch (error) { next(error); }
};

// POST /api/checkout/orders/:id/pay → pago simulado: marca el pedido como pagado y emite el billete.
const pagar = async (req, res, next) => {
  try {
    const pedido = await checkoutService.pagar(req.user.id, req.params.id);
    sinCache(res).status(200).json({ ok: true, message: "Pago completado. Tu reserva está confirmada.", data: pedido });
  } catch (error) { next(error); }
};

module.exports = { checkout, pagar };
