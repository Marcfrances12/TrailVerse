const assert = require("node:assert/strict");
const test = require("node:test");
const cartRepo = require("../src/repos/cart.repo");
const ordersRepo = require("../src/repos/orders.repo");
const checkoutService = require("../src/services/checkout.service");
const ordersService = require("../src/services/orders.service");
const AppError = require("../src/utils/AppError");
const transaccion = require("../src/utils/transaccion");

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
        if (!s || s.stock < cantidad || s.status !== "open") return null;
        s.stock -= cantidad;
        return { ...s };
      },
      liberarPlazas: async (departureId, cantidad) => { salidas[String(departureId)].stock += cantidad; },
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
        const pago = { _id: nuevoId(), method: "simulado", paidAt: null, ...datos };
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
        const pedido = estado.pedidos.find((p) => String(p._id) === String(orderId) && p.status === "pending");
        if (!pedido) return null;
        Object.assign(pedido, { status: "paid", paidAt: fecha });
        return { ...pedido };
      },
      marcarPagoPagado: async (orderId, fecha) => {
        const pago = estado.pagos.find((p) => String(p.orderId) === String(orderId) && p.status === "pending");
        if (pago) Object.assign(pago, { status: "paid", paidAt: fecha });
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

// Ejecuta una prueba con el descuento de stock activado (desactivado por defecto en esta versión).
async function conDescuentoDeStock(ejecutar) {
  checkoutService.CONFIG.descontarStock = true;
  try {
    return await ejecutar();
  } finally {
    checkoutService.CONFIG.descontarStock = false;
  }
}

test("checkout crea pedido pending con sus líneas y pago, vacía el carrito y NO descuenta stock", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);

    assert.equal(pedido.status, "pending");
    assert.equal(pedido.amount, 61); // 25.5 × 2 + 10
    assert.equal(pedido.totalItems, 3);
    assert.equal(pedido.items.length, 2);
    assert.equal(pedido.items[0].price, 25.5);
    assert.equal(pedido.items[0].subtotal, 51);
    assert.equal(pedido.items[0].ruta.nombre, "Pica d'Estats");
    assert.equal(pedido.payment.status, "pending");
    assert.equal(pedido.payment.amount, 61);
    assert.equal(pedido.ticket, null);

    assert.equal(estado.salidas[DEP_A].stock, 5);
    assert.equal(estado.salidas[DEP_B].stock, 3);
    assert.equal(estado.items.length, 0);
  });
});

test("con el descuento de stock activado, el checkout descuenta las plazas", async () => {
  await conDescuentoDeStock(() =>
    conBd(carritoConDos(), async (estado) => {
      await checkoutService.checkout(USER_ID);
      assert.equal(estado.salidas[DEP_A].stock, 3);
      assert.equal(estado.salidas[DEP_B].stock, 2);
    })
  );
});

test("checkout sin carrito o con el carrito vacío → 409", async () => {
  await conBd({ conCarrito: false }, async () => {
    await assert.rejects(checkoutService.checkout(USER_ID), esError(409, "vacío"));
  });
  await conBd({ items: [] }, async (estado) => {
    await assert.rejects(checkoutService.checkout(USER_ID), esError(409, "vacío"));
    assert.equal(estado.pedidos.length, 0);
  });
});

test("checkout con un usuario no activo → 403", async () => {
  await conBd({ ...carritoConDos(), usuarioActivo: false }, async (estado) => {
    await assert.rejects(checkoutService.checkout(USER_ID), esError(403));
    assert.equal(estado.pedidos.length, 0);
  });
});

test("checkout con una línea no disponible → 409 con el motivo y sin tocar nada", async () => {
  const datos = carritoConDos();
  datos.salidas[DEP_B].status = "cancelled";
  await conBd(datos, async (estado) => {
    await assert.rejects(checkoutService.checkout(USER_ID), (error) => {
      esError(409, "no se pueden reservar")(error);
      assert.equal(error.codigo, "CHECKOUT_INVALID_ITEMS");
      assert.equal(error.details.length, 1);
      assert.equal(error.details[0].campo, DEP_B);
      return true;
    });
    assert.equal(estado.pedidos.length, 0);
    assert.equal(estado.salidas[DEP_A].stock, 5);
    assert.equal(estado.items.length, 2);
  });
});

test("checkout con más plazas en el carrito que stock → 409", async () => {
  const datos = carritoConDos();
  datos.salidas[DEP_A].stock = 1;
  await conBd(datos, async (estado) => {
    await assert.rejects(checkoutService.checkout(USER_ID), esError(409));
    assert.equal(estado.pedidos.length, 0);
  });
});

test("checkout con una versión del carrito antigua (If-Match) → 409", async () => {
  await conBd({ ...carritoConDos(), version: 4 }, async (estado) => {
    await assert.rejects(checkoutService.checkout(USER_ID, { versionEsperada: 3 }), (error) => {
      assert.equal(error.codigo, "CART_VERSION_CONFLICT");
      return true;
    });
    assert.equal(estado.pedidos.length, 0);
  });
});

test("con el descuento de stock activado, si una salida se queda sin plazas a mitad se devuelven las ya reservadas", async () => {
  await conDescuentoDeStock(() => conBd(carritoConDos(), async (estado) => {
    const original = ordersRepo.reservarPlazas;
    ordersRepo.reservarPlazas = async (departureId, cantidad) =>
      String(departureId) === DEP_B ? null : original(departureId, cantidad);

    await assert.rejects(checkoutService.checkout(USER_ID), (error) => {
      assert.equal(error.codigo, "CHECKOUT_NO_STOCK");
      return true;
    });
    assert.equal(estado.salidas[DEP_A].stock, 5);
    assert.equal(estado.pedidos.length, 0);
    assert.equal(estado.items.length, 2);
  }));
});

test("pagar marca pedido y pago como paid y emite un billete issued", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    const pagado = await checkoutService.pagar(USER_ID, pedido._id);

    assert.equal(pagado.status, "paid");
    assert.ok(pagado.paidAt);
    assert.equal(pagado.payment.status, "paid");
    assert.equal(pagado.ticket.status, "issued");
    assert.equal(pagado.ticket.amount, 61);
    assert.match(pagado.ticket.code, /^TV-[A-Z2-9]{8}$/);
    assert.equal(estado.tickets.length, 1);
  });
});

test("pagar dos veces (o a la vez) no crea un segundo billete", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    const [a, b] = await Promise.all([
      checkoutService.pagar(USER_ID, pedido._id),
      checkoutService.pagar(USER_ID, pedido._id)
    ]);
    const c = await checkoutService.pagar(USER_ID, pedido._id);

    assert.equal(estado.tickets.length, 1);
    assert.equal(a.ticket.code, b.ticket.code);
    assert.equal(a.ticket.code, c.ticket.code);
  });
});

test("no se puede pagar el pedido de otro usuario ni uno cancelado", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    await assert.rejects(checkoutService.pagar(OTRO_USER, pedido._id), esError(404));

    estado.pedidos[0].status = "cancelled";
    await assert.rejects(checkoutService.pagar(USER_ID, pedido._id), esError(409));
    assert.equal(estado.tickets.length, 0);
  });
});

test("pagar con un id no válido → 400", async () => {
  await conBd({}, async () => {
    await assert.rejects(checkoutService.pagar(USER_ID, "no-es-un-id"), esError(400));
  });
});

test("misTickets devuelve los billetes del usuario con las líneas de su pedido", async () => {
  await conBd(carritoConDos(), async () => {
    const pedido = await checkoutService.checkout(USER_ID);
    await checkoutService.pagar(USER_ID, pedido._id);

    const resultado = await ordersService.misTickets(USER_ID, {});
    assert.equal(resultado.total, 1);
    assert.equal(resultado.data[0].totalItems, 3);
    assert.equal(resultado.data[0].items.length, 2);
    assert.equal(resultado.data[0].items[0].ruta.nombre, "Pica d'Estats");

    const otro = await ordersService.misTickets(OTRO_USER, {});
    assert.equal(otro.total, 0);
  });
});

test("generarCodigo produce localizadores con el formato TV-XXXXXXXX", () => {
  const codigos = new Set(Array.from({ length: 200 }, () => checkoutService.generarCodigo()));
  for (const codigo of codigos) assert.match(codigo, /^TV-[A-HJ-KM-NP-Z2-9]{8}$/);
  assert.ok(codigos.size > 190);
});
