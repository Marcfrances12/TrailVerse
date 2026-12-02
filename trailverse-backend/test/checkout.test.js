const assert = require("node:assert/strict");
const test = require("node:test");
const cartRepo = require("../src/repos/cart.repo");
const ordersRepo = require("../src/repos/orders.repo");
const checkoutService = require("../src/services/checkout.service");
const ordersService = require("../src/services/orders.service");
const expiracion = require("../src/services/order-expiration.service");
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

// ── Checkout ──────────────────────────────────────────────────────────────────

test("checkout crea pedido pending, descuenta stock, caduca en 15 min y vacía el carrito", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const antes = Date.now();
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

    const minutos = (new Date(pedido.expiresAt).getTime() - antes) / 60000;
    assert.ok(minutos > 14.9 && minutos <= 15.1, `caduca en ${minutos} min`);
    assert.equal(estado.pedidos[0].stockReservado, true);

    assert.equal(estado.salidas[DEP_A].stock, 3);
    assert.equal(estado.salidas[DEP_B].stock, 2);
    assert.equal(estado.items.length, 0);
  });
});

test("ORDER_EXPIRATION_MINUTES cambia el tiempo para pagar", async () => {
  const original = process.env.ORDER_EXPIRATION_MINUTES;
  process.env.ORDER_EXPIRATION_MINUTES = "5";
  try {
    await conBd(carritoConDos(), async () => {
      const antes = Date.now();
      const pedido = await checkoutService.checkout(USER_ID);
      const minutos = (new Date(pedido.expiresAt).getTime() - antes) / 60000;
      assert.ok(minutos > 4.9 && minutos <= 5.1);
    });
  } finally {
    if (original === undefined) delete process.env.ORDER_EXPIRATION_MINUTES;
    else process.env.ORDER_EXPIRATION_MINUTES = original;
  }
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

test("checkout con más plazas en el carrito que stock → 409 sin descontar nada", async () => {
  const datos = carritoConDos();
  datos.salidas[DEP_A].stock = 1;
  await conBd(datos, async (estado) => {
    await assert.rejects(checkoutService.checkout(USER_ID), esError(409));
    assert.equal(estado.pedidos.length, 0);
    assert.equal(estado.salidas[DEP_B].stock, 3);
  });
});

test("checkout con una versión del carrito antigua (If-Match) → 409", async () => {
  await conBd({ ...carritoConDos(), version: 4 }, async (estado) => {
    await assert.rejects(checkoutService.checkout(USER_ID, { versionEsperada: 3 }), codigoDe("CART_VERSION_CONFLICT"));
    assert.equal(estado.pedidos.length, 0);
  });
});

test("si una salida se queda sin plazas a mitad del checkout se devuelven las ya reservadas", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const original = ordersRepo.reservarPlazas;
    ordersRepo.reservarPlazas = async (departureId, cantidad) =>
      String(departureId) === DEP_B ? null : original(departureId, cantidad);

    await assert.rejects(checkoutService.checkout(USER_ID), codigoDe("CHECKOUT_NO_STOCK"));
    assert.equal(estado.salidas[DEP_A].stock, 5);
    assert.equal(estado.pedidos.length, 0);
    assert.equal(estado.items.length, 2);
  });
});

test("dos checkouts a la vez por la última plaza: solo uno se la queda", async () => {
  const datos = {
    salidas: { [DEP_A]: salida(DEP_A, { stock: 1 }) },
    items: [{ _id: "i1", departureId: DEP_A, quantity: 1 }]
  };
  await conBd(datos, async (estado) => {
    // Simula que el segundo checkout leyó el carrito antes de que el primero descontara.
    const resultados = await Promise.allSettled([checkoutService.checkout(USER_ID), checkoutService.checkout(USER_ID)]);
    const ok = resultados.filter((r) => r.status === "fulfilled");
    assert.equal(ok.length, 1);
    assert.equal(estado.salidas[DEP_A].stock, 0);
    assert.equal(estado.pedidos.length, 1);
  });
});

test("no deja tener más de 3 pedidos pendientes sin caducar", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pendiente = (extra) => ({ _id: `p${estado.pedidos.length}`, userId: USER_ID, status: "pending", ...extra });
    const futuro = new Date(Date.now() + 10 * 60 * 1000);
    estado.pedidos.push(pendiente({ expiresAt: futuro }), pendiente({ expiresAt: futuro }), pendiente({ expiresAt: futuro }));

    await assert.rejects(checkoutService.checkout(USER_ID), codigoDe("TOO_MANY_PENDING_ORDERS"));
    assert.equal(estado.salidas[DEP_A].stock, 5);

    // Uno caducado ya no cuenta.
    estado.pedidos[0].expiresAt = haceUnMinuto();
    const pedido = await checkoutService.checkout(USER_ID);
    assert.equal(pedido.status, "pending");
  });
});

// ── Pago ──────────────────────────────────────────────────────────────────────

test("pagar: pending → paid, pago paid, billete issued y el stock sigue descontado", async () => {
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
    assert.equal(estado.salidas[DEP_A].stock, 3);
    assert.equal(estado.salidas[DEP_B].stock, 2);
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

test("no se puede pagar el pedido de otro usuario, uno cancelado ni uno caducado", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    await assert.rejects(checkoutService.pagar(OTRO_USER, pedido._id), esError(404));

    estado.pedidos[0].status = "cancelled";
    await assert.rejects(checkoutService.pagar(USER_ID, pedido._id), codigoDe("ORDER_CANCELLED"));
    estado.pedidos[0].status = "expired";
    await assert.rejects(checkoutService.pagar(USER_ID, pedido._id), codigoDe("ORDER_EXPIRED"));
    assert.equal(estado.tickets.length, 0);
  });
});

test("pagar fuera de plazo → 409, el pedido y el pago caducan y se devuelven las plazas", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    estado.pedidos[0].expiresAt = haceUnMinuto();

    await assert.rejects(checkoutService.pagar(USER_ID, pedido._id), codigoDe("ORDER_EXPIRED"));
    assert.equal(estado.pedidos[0].status, "expired");
    assert.ok(estado.pedidos[0].closedAt);
    assert.equal(estado.pagos[0].status, "expired");
    assert.equal(estado.tickets.length, 0);
    assert.equal(estado.salidas[DEP_A].stock, 5);
    assert.equal(estado.salidas[DEP_B].stock, 3);
  });
});

test("pagar con una salida cancelada después del checkout → 409, pedido cancelado y plazas devueltas", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    estado.salidas[DEP_B].status = "cancelled";

    await assert.rejects(checkoutService.pagar(USER_ID, pedido._id), (error) => {
      codigoDe("ORDER_CANCELLED")(error);
      assert.equal(error.details[0].campo, DEP_B);
      return true;
    });
    assert.equal(estado.pedidos[0].status, "cancelled");
    assert.equal(estado.pagos[0].status, "cancelled");
    assert.equal(estado.tickets.length, 0);
    assert.equal(estado.salidas[DEP_A].stock, 5);
    assert.equal(estado.salidas[DEP_B].stock, 3);
  });
});

test("pagar con una salida que ya se ha realizado o se ha borrado → pedido cancelado", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    estado.salidas[DEP_A].startDate = haceUnMinuto();
    await assert.rejects(checkoutService.pagar(USER_ID, pedido._id), codigoDe("ORDER_CANCELLED"));
    assert.equal(estado.pedidos[0].status, "cancelled");
  });
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    estado.salidas[DEP_B].deleted_at = new Date();
    await assert.rejects(checkoutService.pagar(USER_ID, pedido._id), codigoDe("ORDER_CANCELLED"));
  });
});

test("pagar con un pago que no cuadra con el pedido → 409 y no se cobra", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    estado.pagos[0].amount = 1;
    await assert.rejects(checkoutService.pagar(USER_ID, pedido._id), codigoDe("PAYMENT_INVALID"));
    assert.equal(estado.pedidos[0].status, "pending");
    assert.equal(estado.tickets.length, 0);
  });
});

test("pagar con un usuario desactivado tras el checkout → 403", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    ordersRepo.usuarioActivo = async () => null;
    await assert.rejects(checkoutService.pagar(USER_ID, pedido._id), esError(403));
    assert.equal(estado.pedidos[0].status, "pending");
  });
});

test("pagar con un id no válido → 400", async () => {
  await conBd({}, async () => {
    await assert.rejects(checkoutService.pagar(USER_ID, "no-es-un-id"), esError(400));
  });
});

// ── Caducidad ─────────────────────────────────────────────────────────────────

test("expirarCaducados cierra solo los caducados, devuelve sus plazas y es idempotente", async () => {
  await conBd(carritoConDos(), async (estado) => {
    await checkoutService.checkout(USER_ID);
    estado.items = [{ _id: "i3", departureId: DEP_A, quantity: 1 }];
    await checkoutService.checkout(USER_ID);
    assert.equal(estado.salidas[DEP_A].stock, 2);

    estado.pedidos[0].expiresAt = haceUnMinuto();
    assert.equal(await expiracion.expirarCaducados(), 1);
    assert.equal(estado.pedidos[0].status, "expired");
    assert.equal(estado.pedidos[1].status, "pending");
    assert.equal(estado.salidas[DEP_A].stock, 4);
    assert.equal(estado.salidas[DEP_B].stock, 3);

    // Repetirlo no devuelve las plazas otra vez.
    assert.equal(await expiracion.expirarCaducados(), 0);
    assert.equal(estado.salidas[DEP_A].stock, 4);
  });
});

test("un pedido pagado ya no se puede caducar ni cancelar", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    await checkoutService.pagar(USER_ID, pedido._id);
    estado.pedidos[0].expiresAt = haceUnMinuto();

    assert.equal(await expiracion.expirarCaducados(), 0);
    assert.equal(await expiracion.cerrarPedido(pedido._id, "cancelled"), null);
    assert.equal(estado.pedidos[0].status, "paid");
    assert.equal(estado.salidas[DEP_A].stock, 3);
  });
});

test("al devolver plazas nunca se pasa de la capacidad de la salida", async () => {
  await conBd(carritoConDos(), async (estado) => {
    await checkoutService.checkout(USER_ID);
    estado.salidas[DEP_A].capacity = 4; // el admin ha reducido la capacidad
    estado.pedidos[0].expiresAt = haceUnMinuto();
    await expiracion.expirarCaducados();
    assert.equal(estado.salidas[DEP_A].stock, 4);
  });
});

test("los pedidos antiguos sin stock reservado caducan sin devolver plazas", async () => {
  await conBd(carritoConDos(), async (estado) => {
    await checkoutService.checkout(USER_ID);
    Object.assign(estado.pedidos[0], { stockReservado: false, expiresAt: haceUnMinuto() });
    await expiracion.expirarCaducados();
    assert.equal(estado.pedidos[0].status, "expired");
    assert.equal(estado.salidas[DEP_A].stock, 3);
  });
});

test("al leer los pedidos se caducan los que ya han pasado su hora", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pedido = await checkoutService.checkout(USER_ID);
    estado.pedidos[0].expiresAt = haceUnMinuto();

    const lista = await ordersService.misPedidos(USER_ID, {});
    assert.equal(lista.data[0].status, "expired");
    const detalle = await ordersService.getPedidoDeUsuario(USER_ID, pedido._id);
    assert.equal(detalle.status, "expired");
    assert.equal(detalle.payment.status, "expired");
    assert.equal(estado.salidas[DEP_A].stock, 5);
  });
});

// ── Lectura ───────────────────────────────────────────────────────────────────

test("misPedidos con ?status=pending devuelve solo los pendientes de pago (para poder volver a pagarlos)", async () => {
  await conBd(carritoConDos(), async (estado) => {
    const pagado = await checkoutService.checkout(USER_ID);
    await checkoutService.pagar(USER_ID, pagado._id);
    estado.items = [{ _id: "i3", departureId: DEP_A, quantity: 1 }];
    const pendiente = await checkoutService.checkout(USER_ID);

    const resultado = await ordersService.misPedidos(USER_ID, { status: "pending" });
    assert.equal(resultado.total, 1);
    assert.equal(resultado.data[0]._id, String(pendiente._id));
    assert.ok(resultado.data[0].expiresAt);

    await assert.rejects(ordersService.misPedidos(USER_ID, { status: "raro" }), esError(400));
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
