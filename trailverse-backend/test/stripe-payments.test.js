const assert = require("node:assert/strict");
const test = require("node:test");
const checkoutService = require("../src/services/checkout.service");
const stripePayments = require("../src/services/stripe-payments.service");
const gateway = require("../src/services/stripe-gateway.service");
const expiracion = require("../src/services/order-expiration.service");
const { soloRoles } = require("../src/middlewares/role.middleware");
const { USER_ID, OTRO_USER, DEP_A, DEP_B, conBd, esError, carritoConDos, haceUnMinuto, codigoDe } = require("./helpers/bd-falsa");

/**
 * Stripe falso: guarda los PaymentIntents en memoria y respeta las claves de idempotencia
 * (misma clave → mismo objeto), como el Stripe real.
 */
function stripeFalso() {
  let n = 0;
  const intents = new Map();
  const porClave = new Map();
  const reembolsos = new Map();
  const llamadas = { create: 0, retrieve: 0, cancel: 0, refund: 0 };
  const CANCELABLES = ["requires_payment_method", "requires_confirmation", "requires_action"];

  return {
    intents,
    reembolsos,
    llamadas,
    // Simula lo que haría el navegador con confirmCardPayment.
    cobrar: (id, status = "succeeded") => { intents.get(id).status = status; },
    paymentIntents: {
      create: async (params, { idempotencyKey } = {}) => {
        llamadas.create++;
        if (idempotencyKey && porClave.has(idempotencyKey)) return { ...intents.get(porClave.get(idempotencyKey)) };
        const id = `pi_test_${++n}`;
        const intent = { id, client_secret: `${id}_secret_x`, status: "requires_payment_method", ...params };
        intents.set(id, intent);
        if (idempotencyKey) porClave.set(idempotencyKey, id);
        return { ...intent };
      },
      retrieve: async (id) => {
        llamadas.retrieve++;
        const intent = intents.get(id);
        if (!intent) throw Object.assign(new Error("No such payment_intent"), { code: "resource_missing" });
        return { ...intent, metadata: { ...intent.metadata } };
      },
      cancel: async (id) => {
        llamadas.cancel++;
        const intent = intents.get(id);
        if (!CANCELABLES.includes(intent.status)) {
          throw Object.assign(new Error("unexpected state"), { code: "payment_intent_unexpected_state" });
        }
        intent.status = "canceled";
        return { ...intent };
      }
    },
    refunds: {
      create: async (params, { idempotencyKey } = {}) => {
        llamadas.refund++;
        if (reembolsos.has(idempotencyKey)) return reembolsos.get(idempotencyKey);
        const reembolso = { id: `re_test_${reembolsos.size + 1}`, status: "succeeded", ...params };
        reembolsos.set(idempotencyKey, reembolso);
        return reembolso;
      }
    }
  };
}

/** Prueba con BD falsa + Stripe falso + STRIPE_SECRET_KEY configurada. */
async function conStripe(opciones, ejecutar) {
  const falso = stripeFalso();
  const claveOriginal = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = "sk_test_falsa";
  gateway._setCliente(falso);
  try {
    return await conBd(opciones, (estado) => ejecutar(estado, falso));
  } finally {
    gateway._setCliente(null);
    if (claveOriginal === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = claveOriginal;
  }
}

const nuevoPedido = async () => (await checkoutService.checkout(USER_ID))._id;

// ── Crear PaymentIntent ──────────────────────────────────────────────────────

test("intent: crea un PaymentIntent con el importe del pedido en céntimos y lo guarda en el pago", async () => {
  await conStripe(carritoConDos(), async (estado, stripe) => {
    const id = await nuevoPedido();
    const respuesta = await stripePayments.crearIntent(USER_ID, id);

    const intent = stripe.intents.get(respuesta.paymentIntentId);
    assert.equal(respuesta.clientSecret, intent.client_secret);
    assert.equal(intent.amount, 6100); // 2 × 25,50 + 1 × 10 = 61 €
    assert.equal(intent.currency, "eur");
    assert.equal(intent.metadata.orderId, String(id));

    const pago = estado.pagos[0];
    assert.equal(pago.stripePaymentIntentId, intent.id);
    assert.equal(pago.idempotencyKey, `order_${id}_pi`);
    assert.equal(pago.method, "stripe");
    assert.equal(estado.pedidos[0].status, "pending");
  });
});

test("intent: repetirlo (o dos a la vez) reutiliza el mismo PaymentIntent", async () => {
  await conStripe(carritoConDos(), async (estado, stripe) => {
    const id = await nuevoPedido();
    const [a, b] = await Promise.all([stripePayments.crearIntent(USER_ID, id), stripePayments.crearIntent(USER_ID, id)]);
    const c = await stripePayments.crearIntent(USER_ID, id);

    assert.equal(a.paymentIntentId, b.paymentIntentId);
    assert.equal(a.paymentIntentId, c.paymentIntentId);
    assert.equal(stripe.intents.size, 1);
  });
});

test("intent: pedido de otro usuario → 404; pagado → 409; caducado → 409 y se devuelven las plazas", async () => {
  await conStripe(carritoConDos(), async (estado) => {
    const id = await nuevoPedido();
    await assert.rejects(stripePayments.crearIntent(OTRO_USER, id), esError(404));

    estado.pedidos[0].expiresAt = haceUnMinuto();
    await assert.rejects(stripePayments.crearIntent(USER_ID, id), codigoDe("ORDER_EXPIRED"));
    assert.equal(estado.pedidos[0].status, "expired");
    assert.equal(estado.salidas[DEP_A].stock, 5);
    assert.equal(estado.salidas[DEP_B].stock, 3);
  });

  await conStripe(carritoConDos(), async (estado) => {
    const id = await nuevoPedido();
    estado.pedidos[0].status = "paid";
    await assert.rejects(stripePayments.crearIntent(USER_ID, id), codigoDe("ORDER_ALREADY_PAID"));
  });
});

test("intent y confirm sin STRIPE_SECRET_KEY → 503", async () => {
  await conBd(carritoConDos(), async () => {
    const id = await nuevoPedido();
    await assert.rejects(stripePayments.crearIntent(USER_ID, id), esError(503));
    await assert.rejects(stripePayments.confirmar(USER_ID, id), esError(503));
  });
});

// ── Confirmar ───────────────────────────────────────────────────────────────

test("confirm: sin PaymentIntent → 409 y el pedido sigue pendiente", async () => {
  await conStripe(carritoConDos(), async (estado) => {
    const id = await nuevoPedido();
    await assert.rejects(stripePayments.confirmar(USER_ID, id), codigoDe("PAYMENT_INTENT_MISSING"));
    assert.equal(estado.pedidos[0].status, "pending");
  });
});

test("confirm: si Stripe no ha cobrado no se paga nada (fallido / cancelado)", async () => {
  await conStripe(carritoConDos(), async (estado, stripe) => {
    const id = await nuevoPedido();
    const { paymentIntentId } = await stripePayments.crearIntent(USER_ID, id);

    await assert.rejects(stripePayments.confirmar(USER_ID, id), codigoDe("PAYMENT_NOT_COMPLETED"));
    stripe.cobrar(paymentIntentId, "requires_action");
    await assert.rejects(stripePayments.confirmar(USER_ID, id), codigoDe("PAYMENT_NOT_COMPLETED"));
    stripe.cobrar(paymentIntentId, "canceled");
    await assert.rejects(stripePayments.confirmar(USER_ID, id), codigoDe("PAYMENT_CANCELLED"));

    assert.equal(estado.pedidos[0].status, "pending");
    assert.equal(estado.pagos[0].status, "pending");
    assert.equal(estado.tickets.length, 0);
  });
});

test("confirm: con Stripe en processing responde processing sin tocar el pedido", async () => {
  await conStripe(carritoConDos(), async (estado, stripe) => {
    const id = await nuevoPedido();
    const { paymentIntentId } = await stripePayments.crearIntent(USER_ID, id);
    stripe.cobrar(paymentIntentId, "processing");

    const resultado = await stripePayments.confirmar(USER_ID, id);
    assert.equal(resultado.estado, "processing");
    assert.equal(estado.pedidos[0].status, "pending");
  });
});

test("confirm: Stripe succeeded → flujo de pago de siempre (pedido paid, pago paid, billete)", async () => {
  await conStripe(carritoConDos(), async (estado, stripe) => {
    const id = await nuevoPedido();
    const { paymentIntentId } = await stripePayments.crearIntent(USER_ID, id);
    stripe.cobrar(paymentIntentId);

    const { estado: resultado, pedido } = await stripePayments.confirmar(USER_ID, id);
    assert.equal(resultado, "paid");
    assert.equal(pedido.status, "paid");
    assert.equal(estado.pagos[0].status, "paid");
    assert.equal(estado.pagos[0].method, "stripe");
    assert.equal(estado.tickets.length, 1);
    // El stock sigue descontado (se reservó en el checkout).
    assert.equal(estado.salidas[DEP_A].stock, 3);
  });
});

test("confirm: doble clic, reintentos y peticiones a la vez → un solo pago y un solo billete", async () => {
  await conStripe(carritoConDos(), async (estado, stripe) => {
    const id = await nuevoPedido();
    const { paymentIntentId } = await stripePayments.crearIntent(USER_ID, id);
    stripe.cobrar(paymentIntentId);

    const resultados = await Promise.all([
      stripePayments.confirmar(USER_ID, id),
      stripePayments.confirmar(USER_ID, id),
      stripePayments.confirmar(USER_ID, id)
    ]);
    const reintento = await stripePayments.confirmar(USER_ID, id);

    for (const r of [...resultados, reintento]) assert.equal(r.pedido.status, "paid");
    assert.equal(estado.tickets.length, 1);
    assert.equal(stripe.reembolsos.size, 0);
    // Una vez pagado ya no se vuelve a consultar a Stripe.
    const consultas = stripe.llamadas.retrieve;
    await stripePayments.confirmar(USER_ID, id);
    assert.equal(stripe.llamadas.retrieve, consultas);
  });
});

test("confirm: un PaymentIntent que no cuadra con el pedido (importe manipulado) no paga nada", async () => {
  await conStripe(carritoConDos(), async (estado, stripe) => {
    const id = await nuevoPedido();
    const { paymentIntentId } = await stripePayments.crearIntent(USER_ID, id);
    stripe.intents.get(paymentIntentId).amount = 100;
    stripe.cobrar(paymentIntentId);

    await assert.rejects(stripePayments.confirmar(USER_ID, id), codigoDe("PAYMENT_INTENT_MISMATCH"));
    assert.equal(estado.pedidos[0].status, "pending");
    assert.equal(estado.tickets.length, 0);
  });
});

test("confirm: Stripe cobra cuando el pedido ya ha caducado → 409, plazas devueltas y dinero devuelto una sola vez", async () => {
  await conStripe(carritoConDos(), async (estado, stripe) => {
    const id = await nuevoPedido();
    const { paymentIntentId } = await stripePayments.crearIntent(USER_ID, id);
    stripe.cobrar(paymentIntentId);
    estado.pedidos[0].expiresAt = haceUnMinuto();

    await assert.rejects(stripePayments.confirmar(USER_ID, id), codigoDe("ORDER_EXPIRED"));
    await assert.rejects(stripePayments.confirmar(USER_ID, id), codigoDe("ORDER_EXPIRED"));

    assert.equal(estado.pedidos[0].status, "expired");
    assert.equal(estado.salidas[DEP_A].stock, 5);
    assert.equal(estado.tickets.length, 0);
    assert.equal(stripe.reembolsos.size, 1);
    assert.equal(stripe.reembolsos.get(`order_${id}_refund`).payment_intent, paymentIntentId);
    assert.equal(estado.pagos[0].stripeRefundId, "re_test_1");
  });
});

test("confirm: Stripe cobra pero una salida se canceló → pedido cancelado y dinero devuelto", async () => {
  await conStripe(carritoConDos(), async (estado, stripe) => {
    const id = await nuevoPedido();
    const { paymentIntentId } = await stripePayments.crearIntent(USER_ID, id);
    stripe.cobrar(paymentIntentId);
    estado.salidas[DEP_B].status = "cancelled";

    await assert.rejects(stripePayments.confirmar(USER_ID, id), codigoDe("ORDER_CANCELLED"));
    assert.equal(estado.pedidos[0].status, "cancelled");
    assert.equal(stripe.reembolsos.size, 1);
  });
});

// ── Caducidad ───────────────────────────────────────────────────────────────

test("al caducar un pedido se cancela su PaymentIntent, así ya no se puede cobrar", async () => {
  await conStripe(carritoConDos(), async (estado, stripe) => {
    const id = await nuevoPedido();
    const { paymentIntentId } = await stripePayments.crearIntent(USER_ID, id);
    estado.pedidos[0].expiresAt = haceUnMinuto();

    assert.equal(await expiracion.expirarCaducados(), 1);
    assert.equal(stripe.intents.get(paymentIntentId).status, "canceled");
    assert.equal(stripe.reembolsos.size, 0);
  });
});

test("al caducar un pedido que Stripe sí cobró (navegador cerrado antes de confirmar) se devuelve el dinero", async () => {
  await conStripe(carritoConDos(), async (estado, stripe) => {
    const id = await nuevoPedido();
    const { paymentIntentId } = await stripePayments.crearIntent(USER_ID, id);
    stripe.cobrar(paymentIntentId);
    estado.pedidos[0].expiresAt = haceUnMinuto();

    await expiracion.expirarCaducados();
    assert.equal(estado.pedidos[0].status, "expired");
    assert.equal(stripe.reembolsos.size, 1);
  });
});

// ── Rol ─────────────────────────────────────────────────────────────────────

test("soloRoles('USER') deja pasar a USER y rechaza a ADMIN con 403", () => {
  const middleware = soloRoles("USER");
  let resultado;
  middleware({ user: { role: "USER" } }, {}, (error) => { resultado = error; });
  assert.equal(resultado, undefined);
  middleware({ user: { role: "ADMIN" } }, {}, (error) => { resultado = error; });
  assert.equal(resultado.statusCode, 403);
});
