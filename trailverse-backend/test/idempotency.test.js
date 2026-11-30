const assert = require("node:assert/strict");
const test = require("node:test");
const idempotencyRepo = require("../src/repos/idempotency-keys.repo");
const { idempotente } = require("../src/middlewares/idempotency.middleware");
const AppError = require("../src/utils/AppError");

const USER_ID = "65a000000000000000000001";
const CLAVE = "0f8c7a62-6d1b-4f43-9a1e-7f3c2b9d1a55";

/** Tabla de claves en memoria con el mismo comportamiento que el índice único de MongoDB. */
function repoEnMemoria() {
  const filas = new Map();
  let siguiente = 1;
  const id = (userId, key) => `${userId}:${key}`;

  return {
    filas,
    repo: {
      reservar: async (datos) => {
        const clave = id(datos.userId, datos.key);
        if (filas.has(clave)) {
          const error = new Error("E11000 duplicate key error");
          error.code = 11000;
          throw error;
        }
        const fila = { _id: `k${siguiente++}`, ...datos, status: "processing", locked_at: new Date() };
        filas.set(clave, fila);
        return { ...fila };
      },
      buscar: async (userId, key) => {
        const fila = filas.get(id(userId, key));
        return fila ? { ...fila } : null;
      },
      retomarBloqueoCaducado: async (_id, limite) => {
        const fila = [...filas.values()].find((f) => f._id === _id);
        if (!fila || fila.status !== "processing" || fila.locked_at >= limite) return null;
        fila.locked_at = new Date();
        return { ...fila };
      },
      completar: async (_id, responseStatus, responseBody) => {
        const fila = [...filas.values()].find((f) => f._id === _id);
        Object.assign(fila, { status: "completed", responseStatus, responseBody });
      },
      liberar: async (_id) => {
        for (const [clave, fila] of filas) if (fila._id === _id && fila.status === "processing") filas.delete(clave);
      }
    }
  };
}

async function conRepo(ejecutar) {
  const memoria = repoEnMemoria();
  const originales = { ...idempotencyRepo };
  Object.assign(idempotencyRepo, memoria.repo);
  try {
    return await ejecutar(memoria.filas);
  } finally {
    Object.assign(idempotencyRepo, originales);
  }
}

function peticion({ key = CLAVE, body = { departureId: "68d000000000000000000001", quantity: 1 } } = {}) {
  const cabeceras = key ? { "idempotency-key": key } : {};
  return {
    method: "POST",
    baseUrl: "/api/cart",
    path: "/items",
    body,
    user: { id: USER_ID },
    get: (nombre) => cabeceras[nombre.toLowerCase()]
  };
}

function respuesta() {
  const res = { statusCode: 200, cabeceras: {}, cuerpo: undefined };
  let resolver;
  res.enviada = new Promise((r) => { resolver = r; });
  res.status = (codigo) => { res.statusCode = codigo; return res; };
  res.set = (nombre, valor) => { res.cabeceras[nombre] = valor; return res; };
  res.json = (cuerpo) => { res.cuerpo = cuerpo; resolver(); return res; };
  return res;
}

/**
 * Ejecuta el middleware y, si deja pasar la petición, el "controlador".
 * Devuelve { res, error, ejecutado }.
 */
async function ejecutar(req, controlador, opciones = { obligatoria: true }) {
  const res = respuesta();
  let error = null;
  let ejecutado = false;

  await new Promise((terminar) => {
    idempotente(opciones)(req, res, async (err) => {
      if (err) { error = err; return terminar(); }
      ejecutado = true;
      await controlador(req, res);
      terminar();
    }).then(() => { if (res.cuerpo !== undefined) terminar(); });
  });
  if (ejecutado && !error) await res.enviada;
  // Deja que termine el guardado/liberado de la clave.
  await new Promise((r) => setImmediate(r));
  return { res, error, ejecutado };
}

const sumar = (contador) => async (req, res) => {
  contador.veces++;
  res.status(200).json({ ok: true, data: { total_items: contador.veces } });
};

test("sin Idempotency-Key, en una ruta que la exige, se responde 400", async () => {
  await conRepo(async () => {
    const { error, ejecutado } = await ejecutar(peticion({ key: null }), sumar({ veces: 0 }));
    assert.ok(error instanceof AppError);
    assert.equal(error.statusCode, 400);
    assert.equal(ejecutado, false);
  });
});

test("una clave con formato no válido se rechaza con 400", async () => {
  await conRepo(async () => {
    const { error } = await ejecutar(peticion({ key: "corta" }), sumar({ veces: 0 }));
    assert.equal(error.statusCode, 400);
  });
});

test("repetir la misma petición con la misma clave solo la ejecuta una vez y devuelve la misma respuesta", async () => {
  await conRepo(async (filas) => {
    const contador = { veces: 0 };
    const primera = await ejecutar(peticion(), sumar(contador));
    const segunda = await ejecutar(peticion(), sumar(contador));

    assert.equal(contador.veces, 1);
    assert.equal(segunda.ejecutado, false);
    assert.deepEqual(segunda.res.cuerpo, primera.res.cuerpo);
    assert.equal(segunda.res.statusCode, 200);
    assert.equal(segunda.res.cabeceras["Idempotent-Replayed"], "true");
    assert.equal([...filas.values()][0].status, "completed");
  });
});

test("claves distintas son acciones distintas: se ejecutan las dos", async () => {
  await conRepo(async () => {
    const contador = { veces: 0 };
    await ejecutar(peticion({ key: "clave-accion-0001" }), sumar(contador));
    await ejecutar(peticion({ key: "clave-accion-0002" }), sumar(contador));
    assert.equal(contador.veces, 2);
  });
});

test("reutilizar la clave con otro body responde 422", async () => {
  await conRepo(async () => {
    await ejecutar(peticion(), sumar({ veces: 0 }));
    const { error } = await ejecutar(peticion({ body: { departureId: "68d000000000000000000001", quantity: 5 } }), sumar({ veces: 0 }));
    assert.equal(error.statusCode, 422);
    assert.equal(error.codigo, "IDEMPOTENCY_KEY_REUSED");
  });
});

test("si la primera petición sigue en curso, la repetida recibe 409 y no se ejecuta", async () => {
  await conRepo(async (filas) => {
    filas.set(`${USER_ID}:${CLAVE}`, {
      _id: "k-en-curso",
      userId: USER_ID,
      key: CLAVE,
      requestHash: require("../src/middlewares/idempotency.middleware").huella(peticion()),
      status: "processing",
      locked_at: new Date()
    });
    const contador = { veces: 0 };
    const { error, res } = await ejecutar(peticion(), sumar(contador));
    assert.equal(error.statusCode, 409);
    assert.equal(error.codigo, "IDEMPOTENCY_IN_PROGRESS");
    assert.equal(res.cabeceras["Retry-After"], "1");
    assert.equal(contador.veces, 0);
  });
});

test("un bloqueo caducado (la petición murió a medias) se retoma y se ejecuta", async () => {
  await conRepo(async (filas) => {
    filas.set(`${USER_ID}:${CLAVE}`, {
      _id: "k-muerta",
      userId: USER_ID,
      key: CLAVE,
      requestHash: require("../src/middlewares/idempotency.middleware").huella(peticion()),
      status: "processing",
      locked_at: new Date(Date.now() - 60 * 1000)
    });
    const contador = { veces: 0 };
    const { ejecutado } = await ejecutar(peticion(), sumar(contador));
    assert.equal(ejecutado, true);
    assert.equal(contador.veces, 1);
  });
});

test("si la petición falla se libera la clave y se puede reintentar con la misma", async () => {
  await conRepo(async (filas) => {
    const fallar = async (req, res) => res.status(409).json({ ok: false, error: "Sin plazas" });
    await ejecutar(peticion(), fallar);
    assert.equal(filas.size, 0);

    const contador = { veces: 0 };
    const { ejecutado } = await ejecutar(peticion(), sumar(contador));
    assert.equal(ejecutado, true);
    assert.equal(contador.veces, 1);
  });
});

test("las claves son por usuario: la misma clave de otro usuario no se mezcla", async () => {
  await conRepo(async () => {
    const contador = { veces: 0 };
    await ejecutar(peticion(), sumar(contador));
    const otro = { ...peticion(), user: { id: "65a000000000000000000002" } };
    const { ejecutado } = await ejecutar(otro, sumar(contador));
    assert.equal(ejecutado, true);
    assert.equal(contador.veces, 2);
  });
});

test("en rutas donde es opcional, sin cabecera la petición pasa sin tocar la tabla", async () => {
  await conRepo(async (filas) => {
    const contador = { veces: 0 };
    const { ejecutado } = await ejecutar(peticion({ key: null }), sumar(contador), { obligatoria: false });
    assert.equal(ejecutado, true);
    assert.equal(filas.size, 0);
  });
});
