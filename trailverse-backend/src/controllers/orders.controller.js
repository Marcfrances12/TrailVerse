const ordersService = require("../services/orders.service");

const sinCache = (res) => res.set("Cache-Control", "private, no-store");

const misPedidos = async (req, res, next) => {
  try {
    const resultado = await ordersService.misPedidos(req.user.id, req.query);
    sinCache(res).status(200).json({ ok: true, ...resultado });
  } catch (error) { next(error); }
};

const miPedido = async (req, res, next) => {
  try {
    const pedido = await ordersService.getPedidoDeUsuario(req.user.id, req.params.id);
    sinCache(res).status(200).json({ ok: true, data: pedido });
  } catch (error) { next(error); }
};

const misTickets = async (req, res, next) => {
  try {
    const resultado = await ordersService.misTickets(req.user.id, req.query);
    sinCache(res).status(200).json({ ok: true, ...resultado });
  } catch (error) { next(error); }
};

// ── Admin ──
const listarPedidosAdmin = async (req, res, next) => {
  try {
    const resultado = await ordersService.listarPedidosAdmin(req.query);
    res.status(200).json({ ok: true, ...resultado });
  } catch (error) { next(error); }
};

const getPedidoAdmin = async (req, res, next) => {
  try {
    const pedido = await ordersService.getPedidoAdmin(req.params.id);
    res.status(200).json({ ok: true, data: pedido });
  } catch (error) { next(error); }
};

const listarTicketsAdmin = async (req, res, next) => {
  try {
    const resultado = await ordersService.listarTicketsAdmin(req.query);
    res.status(200).json({ ok: true, ...resultado });
  } catch (error) { next(error); }
};

module.exports = { misPedidos, miPedido, misTickets, listarPedidosAdmin, getPedidoAdmin, listarTicketsAdmin };
