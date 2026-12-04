const assert = require("node:assert/strict");
const cartRepo = require("../../src/repos/cart.repo");
const ordersRepo = require("../../src/repos/orders.repo");
const AppError = require("../../src/utils/AppError");
const transaccion = require("../../src/utils/transaccion");

// BD en memoria compartida por los tests de checkout y de pagos con Stripe.

const USER_ID = "65a000000000000000000001";
const OTRO_USER = "65a000000000000000000002";
const CART = { _id: "66c000000000000000000001", userId: USER_ID };
const DEP_A = "68d000000000000000000001";
const DEP_B = "68d000000000000000000002";

const manana = () => new Date(Date.now() + 24 * 60 * 60 * 1000);

const ruta = (extra = {}) => ({
  _id: "67a000000000000000000001",
  nombre: "Pica d'Estats",
  slug: "pica-destats",
  status: "published",
  isActive: true,
  deleted_at: null,
  ...extra
});

const salida = (id, extra = {}) => ({
  _id: id,
  rutaId: ruta(),
  startDate: manana(),
  endDate: null,
  meetingPoint: "Parking",
  price: { amount: 25.5, currency: "EUR" },
  stock: 5,
  capacity: 10,
  status: "open",
  isActive: true,
  deleted_at: null,
  ...extra
});

/**
 * BD en memoria: carrito + pedidos. Sustituye a cartRepo y ordersRepo durante cada prueba.
 * Las escrituras condicionadas (reservarPlazas, marcarPedidoPagado, emitirTicket) se comportan
 * como en MongoDB: comprueban y escriben en un solo paso.
 */
function bdFalsa({ salidas = {}, items = [], conCarrito = true, usuarioActivo = true, version = 0 } = {}) {
  let siguiente = 1;
  const nuevoId = () => `6f${String(siguiente++).padStart(22, "0")}`;
  const estado = {
    carrito: conCarrito ? { ...CART, version } : null,
    items: items.map((item) => ({ ...item })),
    salidas,
    pedidos: [],
    lineas: [],
    pagos: [],
    tickets: []
  };

  const porPedido = (lista, ids) => lista.filter((x) => ids.map(String).includes(String(x.orderId)));

  return {
    estado,
    cart: {
      carritoDeUsuario: async () => (estado.carrito ? { ...estado.carrito } : null),
      bloquearCarrito: async (cartId, versionEsperada) => {
        if (versionEsperada !== null && versionEsperada !== undefined && versionEsperada !== estado.carrito.version) return null;
        estado.carrito.version += 1;
        return { ...estado.carrito };
      },
      itemsDeCarrito: async () =>
        estado.items.map((item) => ({ ...item, departureId: salidas[item.departureId] ?? null })),
      vaciar: async () => { estado.items = []; }
    },
    orders: {
      usuarioActivo: async (userId) => (usuarioActivo ? { _id: userId } : null),
      reservarPlazas: async (departureId, cantidad) => {
        const s = salidas[String(departureId)];
        if (!s || s.stock < cantidad || s.status !== "open" || !s.isActive || s.deleted_at) return null;
        s.stock -= cantidad;
        return { ...s };
      },
      liberarPlazas: async (departureId, cantidad) => {
        const s = salidas[String(departureId)];
        if (s) s.stock = Math.min(s.stock + cantidad, s.capacity);
      },
      salidasPorIds: async (ids) => ids.map((id) => salidas[String(id)]).filter(Boolean).map((s) => ({ ...s })),
      contarPendientesVigentes: async (userId, fecha) =>
        estado.pedidos.filter((p) =>
          String(p.userId) === String(userId) && p.status === "pending" && (!p.expiresAt || p.expiresAt > fecha)
        ).length,
      crearPedido: async (datos) => {
        const pedido = { _id: nuevoId(), paidAt: null, created_at: new Date(), ...datos };
        estado.pedidos.push(pedido);
        return { ...pedido };
      },
      crearLineas: async (lineas) => {
        const creadas = lineas.map((linea) => ({ _id: nuevoId(), ...linea }));
        estado.lineas.push(...creadas);
        return creadas;
      },
      crearPago: async (datos) => {
        const pago = {
          _id: nuevoId(), method: "simulado", paidAt: null,
          stripePaymentIntentId: null, idempotencyKey: null, stripeRefundId: null, refundedAt: null,
          ...datos
        };
        estado.pagos.push(pago);
        return { ...pago };
      },
      eliminarPedidoCompleto: async (orderId) => {
        estado.pedidos = estado.pedidos.filter((p) => String(p._id) !== String(orderId));
        estado.lineas = estado.lineas.filter((l) => String(l.orderId) !== String(orderId));
        estado.pagos = estado.pagos.filter((p) => String(p.orderId) !== String(orderId));
      },
      pedidoDeUsuario: async (orderId, userId) => {
        const pedido = estado.pedidos.find((p) => String(p._id) === String(orderId) && String(p.userId) === String(userId));
        return pedido ? { ...pedido } : null;
      },
      marcarPedidoPagado: async (orderId, fecha) => {
        const pedido = estado.pedidos.find((p) =>
          String(p._id) === String(orderId) && p.status === "pending" && (!p.expiresAt || p.expiresAt > fecha)
        );
        if (!pedido) return null;
        Object.assign(pedido, { status: "paid", paidAt: fecha });
        return { ...pedido };
      },
      marcarPagoPagado: async (orderId, fecha) => {
        const pago = estado.pagos.find((p) => String(p.orderId) === String(orderId) && p.status === "pending");
        if (pago) Object.assign(pago, { status: "paid", paidAt: fecha });
      },
      cerrarPedidoPendiente: async (orderId, nuevo, fecha) => {
        const pedido = estado.pedidos.find((p) =>
          String(p._id) === String(orderId) && p.status === "pending" &&
          (nuevo !== "expired" || (p.expiresAt && p.expiresAt <= fecha))
        );
        if (!pedido) return null;
        Object.assign(pedido, { status: nuevo, closedAt: fecha });
        return { ...pedido };
      },
      asignarPaymentIntent: async (orderId, paymentIntentId, idempotencyKey) => {
        const pago = estado.pagos.find((p) =>
          String(p.orderId) === String(orderId) && p.status === "pending" && p.stripePaymentIntentId === null
        );
        if (!pago) return null;
        Object.assign(pago, { stripePaymentIntentId: paymentIntentId, idempotencyKey, method: "stripe" });
        return { ...pago };
      },
      registrarReembolso: async (orderId, refundId, fecha) => {
        const pago = estado.pagos.find((p) => String(p.orderId) === String(orderId) && p.stripeRefundId === null);
        if (pago) Object.assign(pago, { stripeRefundId: refundId, refundedAt: fecha });
      },
      cerrarPago: async (orderId, nuevo) => {
        const pago = estado.pagos.find((p) => String(p.orderId) === String(orderId) && p.status === "pending");
        if (pago) pago.status = nuevo;
      },
      pedidosCaducados: async (fecha, limite) =>
        estado.pedidos
          .filter((p) => p.status === "pending" && p.expiresAt && p.expiresAt <= fecha)
          .slice(0, limite)
          .map((p) => ({ _id: p._id })),
      listarPedidosDeUsuario: async (userId, { status } = {}) => {
        const items = estado.pedidos.filter((p) => String(p.userId) === String(userId) && (!status || p.status === status));
        return { items: items.map((p) => ({ ...p })), total: items.length };
      },
      emitirTicket: async ({ orderId, userId, amount, currency, code, fecha }) => {
        let ticket = estado.tickets.find((t) => String(t.orderId) === String(orderId));
        if (!ticket) {
          ticket = { _id: nuevoId(), orderId, userId, amount, currency, code, status: "issued", issuedAt: fecha, created_at: fecha };
          estado.tickets.push(ticket);
        }
        return { ...ticket };
      },
      lineasDePedidos: async (ids) => porPedido(estado.lineas, ids),
      pagosDePedidos: async (ids) => porPedido(estado.pagos, ids),
      ticketsDePedidos: async (ids) => porPedido(estado.tickets, ids),
      listarTicketsDeUsuario: async (userId) => {
        const items = estado.tickets.filter((t) => String(t.userId) === String(userId));
        return { items, total: items.length };
      }
    }
  };
}

async function conBd(opciones, ejecutar) {
  const falsa = bdFalsa(opciones);
  const originalesCart = { ...cartRepo };
  const originalesOrders = { ...ordersRepo };
  const transaccionOriginal = transaccion.conTransaccion;
  Object.assign(cartRepo, falsa.cart);
  Object.assign(ordersRepo, falsa.orders);
  // Sin BD real se ejecuta como en un MongoDB standalone (session = null).
  transaccion.conTransaccion = async (trabajo) => trabajo(null);
  try {
    return await ejecutar(falsa.estado);
  } finally {
    Object.assign(cartRepo, originalesCart);
    Object.assign(ordersRepo, originalesOrders);
    transaccion.conTransaccion = transaccionOriginal;
  }
}

const esError = (statusCode, message) => (error) => {
  assert.ok(error instanceof AppError, error?.message);
  assert.equal(error.statusCode, statusCode);
  if (message) assert.match(error.message, message instanceof RegExp ? message : new RegExp(message));
  return true;
};

const carritoConDos = () => ({
  salidas: { [DEP_A]: salida(DEP_A), [DEP_B]: salida(DEP_B, { price: { amount: 10, currency: "EUR" }, stock: 3 }) },
  items: [
    { _id: "i1", departureId: DEP_A, quantity: 2 },
    { _id: "i2", departureId: DEP_B, quantity: 1 }
  ]
});

const haceUnMinuto = () => new Date(Date.now() - 60 * 1000);
const codigoDe = (codigo) => (error) => {
  assert.ok(error instanceof AppError, error?.message);
  assert.equal(error.codigo, codigo);
  return true;
};

module.exports = {
  USER_ID, OTRO_USER, CART, DEP_A, DEP_B,
  manana, ruta, salida, bdFalsa, conBd, esError, carritoConDos, haceUnMinuto, codigoDe
};
