const Order = require("../models/order.model");
const OrderItem = require("../models/order-item.model");
const Payment = require("../models/payment.model");
const BookingTicket = require("../models/booking-ticket.model");
const Departure = require("../models/departure.model");
const User = require("../models/user.model");

/**
 * Pedidos, líneas de pedido, pagos y billetes (booking tickets).
 * Igual que en el carrito, las funciones que escriben aceptan `session`: si llega una, la consulta
 * forma parte de esa transacción; si es null (MongoDB standalone), se ejecuta como operación normal.
 */

const CAMPOS_USUARIO = "email username";

const usuarioActivo = async (userId, session = null) =>
  User.findOne({ _id: userId, isActive: true, deleted_at: null }).select("_id").session(session).lean();

// ── Stock ──────────────────────────────────────────────────────────────────────

/**
 * Descuenta plazas SOLO si quedan suficientes y la salida sigue abierta. La condición va en el
 * filtro, así que es atómica: dos checkouts simultáneos no pueden quedarse la misma última plaza.
 * Devuelve null si no se pudo descontar.
 */
const reservarPlazas = async (departureId, cantidad, session = null) =>
  Departure.findOneAndUpdate(
    { _id: departureId, stock: { $gte: cantidad }, status: "open", isActive: true, deleted_at: null },
    { $inc: { stock: -cantidad } },
    { new: true, session }
  ).lean();

// Devuelve plazas (para deshacer un checkout que falla a medias sin transacción).
const liberarPlazas = async (departureId, cantidad, session = null) =>
  Departure.updateOne({ _id: departureId }, { $inc: { stock: cantidad } }, { session });

// ── Creación ───────────────────────────────────────────────────────────────────

const crearPedido = async (datos, session = null) => {
  const [pedido] = await Order.create([datos], { session });
  return pedido.toObject();
};

const crearLineas = async (lineas, session = null) => {
  const creadas = await OrderItem.insertMany(lineas, { session });
  return creadas.map((linea) => linea.toObject());
};

const crearPago = async (datos, session = null) => {
  const [pago] = await Payment.create([datos], { session });
  return pago.toObject();
};

// Borra un pedido con sus líneas y su pago (para deshacer un checkout que falla sin transacción).
const eliminarPedidoCompleto = async (orderId) => {
  await Promise.all([
    OrderItem.deleteMany({ orderId }),
    Payment.deleteMany({ orderId }),
    BookingTicket.deleteMany({ orderId })
  ]);
  await Order.deleteOne({ _id: orderId });
};

// ── Pago ───────────────────────────────────────────────────────────────────────

// Pasa el pedido de pending a paid de forma atómica. Devuelve null si ya no estaba pending.
const marcarPedidoPagado = async (orderId, fecha, session = null) =>
  Order.findOneAndUpdate(
    { _id: orderId, status: "pending" },
    { $set: { status: "paid", paidAt: fecha } },
    { new: true, session }
  ).lean();

const marcarPagoPagado = async (orderId, fecha, session = null) =>
  Payment.updateOne({ orderId, status: "pending" }, { $set: { status: "paid", paidAt: fecha } }, { session });

/**
 * Emite el billete del pedido. Upsert por orderId: si ya existe se devuelve tal cual,
 * así reintentar el pago nunca crea un segundo billete.
 */
const emitirTicket = async ({ orderId, userId, amount, currency, code, fecha }, session = null) =>
  BookingTicket.findOneAndUpdate(
    { orderId },
    { $setOnInsert: { orderId, userId, amount, currency, code, status: "issued", issuedAt: fecha } },
    { upsert: true, new: true, session }
  ).lean();

// ── Lectura ────────────────────────────────────────────────────────────────────

const pedidoDeUsuario = async (orderId, userId, session = null) =>
  Order.findOne({ _id: orderId, userId }).session(session).lean();

const pedidoPorId = async (orderId) =>
  Order.findById(orderId)
    .populate({ path: "userId", select: CAMPOS_USUARIO, populate: { path: "profile", select: "name" } })
    .lean();

const lineasDePedidos = async (orderIds) =>
  OrderItem.find({ orderId: { $in: orderIds } }).sort({ created_at: 1 }).lean();

const pagosDePedidos = async (orderIds) => Payment.find({ orderId: { $in: orderIds } }).lean();

const ticketsDePedidos = async (orderIds) => BookingTicket.find({ orderId: { $in: orderIds } }).lean();

async function paginar(Modelo, filtro, { page, limit }, populate = null) {
  let consulta = Modelo.find(filtro).sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit);
  if (populate) consulta = consulta.populate(populate);
  const [items, total] = await Promise.all([consulta.lean(), Modelo.countDocuments(filtro)]);
  return { items, total };
}

const POPULATE_USUARIO = { path: "userId", select: CAMPOS_USUARIO, populate: { path: "profile", select: "name" } };

const listarPedidosDeUsuario = async (userId, opciones) => paginar(Order, { userId }, opciones);

const listarPedidosAdmin = async ({ page, limit, status, userId }) => {
  const filtro = {};
  if (status) filtro.status = status;
  if (userId) filtro.userId = userId;
  return paginar(Order, filtro, { page, limit }, POPULATE_USUARIO);
};

const listarTicketsDeUsuario = async (userId, opciones) => paginar(BookingTicket, { userId }, opciones);

const listarTicketsAdmin = async ({ page, limit, status, userId, code }) => {
  const filtro = {};
  if (status) filtro.status = status;
  if (userId) filtro.userId = userId;
  if (code) filtro.code = code;
  return paginar(BookingTicket, filtro, { page, limit }, POPULATE_USUARIO);
};

module.exports = {
  usuarioActivo,
  reservarPlazas,
  liberarPlazas,
  crearPedido,
  crearLineas,
  crearPago,
  eliminarPedidoCompleto,
  marcarPedidoPagado,
  marcarPagoPagado,
  emitirTicket,
  pedidoDeUsuario,
  pedidoPorId,
  lineasDePedidos,
  pagosDePedidos,
  ticketsDePedidos,
  listarPedidosDeUsuario,
  listarPedidosAdmin,
  listarTicketsDeUsuario,
  listarTicketsAdmin
};
