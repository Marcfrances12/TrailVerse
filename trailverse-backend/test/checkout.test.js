const assert = require("node:assert/strict");
const test = require("node:test");
const ordersRepo = require("../src/repos/orders.repo");
const checkoutService = require("../src/services/checkout.service");
const ordersService = require("../src/services/orders.service");
const expiracion = require("../src/services/order-expiration.service");
const AppError = require("../src/utils/AppError");
const {
  USER_ID, OTRO_USER, CART, DEP_A, DEP_B,
  manana, ruta, salida, bdFalsa, conBd, esError, carritoConDos, haceUnMinuto, codigoDe
} = require("./helpers/bd-falsa");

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
