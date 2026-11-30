const crypto = require("crypto");
const idempotencyRepo = require("../repos/idempotency-keys.repo");
const AppError = require("../utils/AppError");

/**
 * Idempotencia con la cabecera Idempotency-Key.
 *
 * El cliente genera una clave única (UUID) por cada acción del usuario y la repite si reintenta.
 * Así, aunque la misma petición llegue varias veces (reintento por timeout, doble envío...),
 * solo se ejecuta una vez:
 *
 * - Clave nueva           → se guarda como "processing", se ejecuta la petición y se guarda la respuesta.
 * - Clave ya completada   → se devuelve la respuesta guardada, sin volver a ejecutar nada.
 * - Clave aún en curso    → 409: la primera petición todavía no ha terminado.
 * - Misma clave, otro body→ 422: la clave se está reutilizando para otra cosa.
 *
 * Solo se guardan las respuestas 2xx. Si la petición falla, la clave se libera
 * para que el cliente pueda reintentar con la misma.
 *
 * Uso (después de authenticate y validate): idempotente({ obligatoria: true })
 */

const FORMATO_CLAVE = /^[A-Za-z0-9_-]{8,128}$/;
// Si una petición lleva más de esto en "processing", se considera muerta y otra puede retomarla.
const BLOQUEO_MAXIMO_MS = 30 * 1000;

function huella(req) {
  const contenido = JSON.stringify({ method: req.method, path: req.baseUrl + req.path, body: req.body ?? {} });
  return crypto.createHash("sha256").update(contenido).digest("hex");
}

function conflicto(mensaje, codigo) {
  const error = AppError.conflict(mensaje);
  error.codigo = codigo;
  return error;
}

const idempotente = ({ obligatoria = false } = {}) => async (req, res, next) => {
  const key = req.get("Idempotency-Key");

  if (!key) {
    return obligatoria
      ? next(AppError.badRequest("Falta la cabecera Idempotency-Key"))
      : next();
  }
  if (!FORMATO_CLAVE.test(key)) {
    return next(AppError.badRequest("La cabecera Idempotency-Key no es válida (8-128 caracteres: letras, números, - o _)"));
  }

  const userId = req.user.id;
  const requestHash = huella(req);
  let registro = null;

  try {
    registro = await idempotencyRepo.reservar({
      userId,
      key,
      method: req.method,
      path: req.baseUrl + req.path,
      requestHash
    });
  } catch (error) {
    if (error?.code !== 11000) return next(error);
  }

  // La clave ya existía: no se vuelve a ejecutar la petición.
  if (!registro) {
    try {
      const existente = await idempotencyRepo.buscar(userId, key);

      if (!existente) {
        // Se liberó justo ahora (la otra petición falló): el cliente puede reintentar.
        return next(conflicto("La petición anterior con esta Idempotency-Key acaba de terminar. Inténtalo de nuevo.", "IDEMPOTENCY_RETRY"));
      }
      if (existente.requestHash !== requestHash) {
        const error = new AppError("Esta Idempotency-Key ya se usó con una petición distinta", 422);
        error.codigo = "IDEMPOTENCY_KEY_REUSED";
        return next(error);
      }
      if (existente.status === "completed") {
        res.set("Idempotent-Replayed", "true");
        return res.status(existente.responseStatus).json(existente.responseBody);
      }

      // Sigue en "processing". Si lleva demasiado, su petición murió: esta la retoma.
      const limite = new Date(Date.now() - BLOQUEO_MAXIMO_MS);
      registro = await idempotencyRepo.retomarBloqueoCaducado(existente._id, limite);
      if (!registro) {
        res.set("Retry-After", "1");
        return next(conflicto("Ya hay una petición en curso con esta Idempotency-Key", "IDEMPOTENCY_IN_PROGRESS"));
      }
    } catch (error) {
      return next(error);
    }
  }

  // Se intercepta la respuesta (también la del errorHandler) para guardarla o liberar la clave
  // ANTES de enviarla: así un reintento inmediato ya encuentra la respuesta guardada.
  const jsonOriginal = res.json.bind(res);
  res.json = (body) => {
    res.json = jsonOriginal;
    const status = res.statusCode;
    const guardar = status >= 200 && status < 300
      ? idempotencyRepo.completar(registro._id, status, body)
      : idempotencyRepo.liberar(registro._id);

    guardar
      .catch((error) => console.error("[idempotencia] No se pudo actualizar la clave:", error.message))
      .finally(() => jsonOriginal(body));
    return res;
  };

  next();
};

module.exports = { idempotente, huella, BLOQUEO_MAXIMO_MS };
