const ordersRepo = require("../repos/orders.repo");
const expiracion = require("./order-expiration.service");
const AppError = require("../utils/AppError");
const { validarConZod } = require("../utils/validar");
const {
  orderIdParamSchema,
  paginaQuerySchema,
  misPedidosQuerySchema,
  listarPedidosAdminQuerySchema,
  listarTicketsAdminQuerySchema
} = require("../validators/orders.validator");

const MENSAJE_NO_ENCONTRADO = "Pedido no encontrado";

const idString = (valor) => (valor == null ? null : String(valor._id ?? valor));

function agruparPor(lista, campo) {
  const mapa = new Map();
  for (const elemento of lista) {
    const clave = String(elemento[campo]);
    if (!mapa.has(clave)) mapa.set(clave, []);
    mapa.get(clave).push(elemento);
  }
  return mapa;
}

// ── Presentación ───────────────────────────────────────────────────────────────

function presentarUsuario(usuario) {
  if (!usuario || typeof usuario !== "object") return { _id: idString(usuario), email: null, nombre: "Usuario eliminado" };
  return {
    _id: String(usuario._id),
    email: usuario.email ?? null,
    nombre: usuario.profile?.name || usuario.username || usuario.email || "Usuario"
  };
}

function presentarLinea(linea) {
  return {
    _id: String(linea._id),
    departureId: String(linea.departureId),
    quantity: linea.quantity,
    price: linea.price,
    subtotal: linea.subtotal,
    currency: linea.currency,
    salida: {
      startDate: linea.salida?.startDate ?? null,
      endDate: linea.salida?.endDate ?? null,
      meetingPoint: linea.salida?.meetingPoint ?? ""
    },
    ruta: {
      _id: idString(linea.ruta?._id),
      nombre: linea.ruta?.nombre ?? "",
      slug: linea.ruta?.slug ?? ""
    }
  };
}

function presentarPago(pago) {
  if (!pago) return null;
  return {
    _id: String(pago._id),
    status: pago.status,
    amount: pago.amount,
    currency: pago.currency,
    method: pago.method,
    paidAt: pago.paidAt ?? null
  };
}

function presentarTicket(ticket) {
  if (!ticket) return null;
  return {
    _id: String(ticket._id),
    orderId: String(ticket.orderId),
    code: ticket.code,
    status: ticket.status,
    amount: ticket.amount,
    currency: ticket.currency,
    issuedAt: ticket.issuedAt ?? null,
    created_at: ticket.created_at
  };
}

function presentarPedido(pedido, { lineas = [], pago = null, ticket = null, conUsuario = false } = {}) {
  return {
    _id: String(pedido._id),
    status: pedido.status,
    amount: pedido.amount,
    currency: pedido.currency,
    totalItems: pedido.totalItems,
    created_at: pedido.created_at,
    expiresAt: pedido.expiresAt ?? null,
    paidAt: pedido.paidAt ?? null,
    closedAt: pedido.closedAt ?? null,
    ...(conUsuario && { usuario: presentarUsuario(pedido.userId) }),
    items: lineas.map(presentarLinea),
    payment: presentarPago(pago),
    ticket: presentarTicket(ticket)
  };
}

// Carga líneas, pagos y billetes de varios pedidos con 3 consultas (no una por pedido).
async function completarPedidos(pedidos, { conUsuario = false } = {}) {
  if (!pedidos.length) return [];
  const ids = pedidos.map((pedido) => pedido._id);
  const [lineas, pagos, tickets] = await Promise.all([
    ordersRepo.lineasDePedidos(ids),
    ordersRepo.pagosDePedidos(ids),
    ordersRepo.ticketsDePedidos(ids)
  ]);
  const lineasPorPedido = agruparPor(lineas, "orderId");
  const pagoPorPedido = new Map(pagos.map((pago) => [String(pago.orderId), pago]));
  const ticketPorPedido = new Map(tickets.map((ticket) => [String(ticket.orderId), ticket]));

  return pedidos.map((pedido) => {
    const clave = String(pedido._id);
    return presentarPedido(pedido, {
      lineas: lineasPorPedido.get(clave) ?? [],
      pago: pagoPorPedido.get(clave) ?? null,
      ticket: ticketPorPedido.get(clave) ?? null,
      conUsuario
    });
  });
}

// Billetes con las líneas de su pedido (ruta, fecha, plazas), que es lo que el cliente quiere ver.
async function completarTickets(tickets, { conUsuario = false } = {}) {
  if (!tickets.length) return [];
  const lineas = await ordersRepo.lineasDePedidos(tickets.map((ticket) => ticket.orderId));
  const lineasPorPedido = agruparPor(lineas, "orderId");

  return tickets.map((ticket) => {
    const items = (lineasPorPedido.get(String(ticket.orderId)) ?? []).map(presentarLinea);
    return {
      ...presentarTicket(ticket),
      ...(conUsuario && { usuario: presentarUsuario(ticket.userId) }),
      totalItems: items.reduce((suma, item) => suma + item.quantity, 0),
      items
    };
  });
}

const respuestaPaginada = ({ items, total }, { page, limit }, data) => ({
  data,
  total,
  page,
  limit,
  totalPages: Math.max(1, Math.ceil(total / limit))
});

/**
 * Antes de mostrar pedidos se caducan los que ya han pasado su hora, por si el proceso periódico
 * aún no ha llegado: así nadie ve como "pendiente" un pedido que ya no se puede pagar.
 * Si falla no impide la lectura (lo volverá a intentar el proceso periódico).
 */
async function caducarPendientes() {
  try {
    await expiracion.expirarCaducados();
  } catch (error) {
    console.error("[caducidad] No se pudieron caducar pedidos antes de leerlos:", error.message);
  }
}

// ── Cliente ────────────────────────────────────────────────────────────────────

function validarId(id) {
  return validarConZod(orderIdParamSchema, { id }, "params").id;
}

async function getPedidoDeUsuario(userId, orderId) {
  const id = validarId(orderId);
  await caducarPendientes();
  const pedido = await ordersRepo.pedidoDeUsuario(id, userId);
  if (!pedido) throw AppError.notFound(MENSAJE_NO_ENCONTRADO);
  const [completo] = await completarPedidos([pedido]);
  return completo;
}

async function misPedidos(userId, query = {}) {
  const opciones = validarConZod(misPedidosQuerySchema, query, "query");
  await caducarPendientes();
  const resultado = await ordersRepo.listarPedidosDeUsuario(userId, opciones);
  return respuestaPaginada(resultado, opciones, await completarPedidos(resultado.items));
}

async function misTickets(userId, query = {}) {
  const opciones = validarConZod(paginaQuerySchema, query, "query");
  const resultado = await ordersRepo.listarTicketsDeUsuario(userId, opciones);
  return respuestaPaginada(resultado, opciones, await completarTickets(resultado.items));
}

// ── Admin ──────────────────────────────────────────────────────────────────────

async function listarPedidosAdmin(query = {}) {
  const opciones = validarConZod(listarPedidosAdminQuerySchema, query, "query");
  await caducarPendientes();
  const resultado = await ordersRepo.listarPedidosAdmin(opciones);
  return respuestaPaginada(resultado, opciones, await completarPedidos(resultado.items, { conUsuario: true }));
}

async function getPedidoAdmin(orderId) {
  const id = validarId(orderId);
  await caducarPendientes();
  const pedido = await ordersRepo.pedidoPorId(id);
  if (!pedido) throw AppError.notFound(MENSAJE_NO_ENCONTRADO);
  const [completo] = await completarPedidos([pedido], { conUsuario: true });
  return completo;
}

async function listarTicketsAdmin(query = {}) {
  const opciones = validarConZod(listarTicketsAdminQuerySchema, query, "query");
  const resultado = await ordersRepo.listarTicketsAdmin(opciones);
  return respuestaPaginada(resultado, opciones, await completarTickets(resultado.items, { conUsuario: true }));
}

module.exports = {
  getPedidoDeUsuario,
  misPedidos,
  misTickets,
  listarPedidosAdmin,
  getPedidoAdmin,
  listarTicketsAdmin,
  presentarPedido,
  MENSAJE_NO_ENCONTRADO
};
