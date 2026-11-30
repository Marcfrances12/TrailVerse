const IdempotencyKey = require("../models/idempotency-key.model");

// Intenta quedarse la clave. Si ya existe, el índice único lanza E11000.
const reservar = async ({ userId, key, method, path, requestHash }) =>
  IdempotencyKey.create({ userId, key, method, path, requestHash, status: "processing", locked_at: new Date() });

const buscar = async (userId, key) => IdempotencyKey.findOne({ userId, key }).lean();

// Recupera una clave que quedó en "processing" porque su petición murió (caída del servidor...).
// Solo una petición lo consigue: la condición locked_at < limite se evalúa de forma atómica.
const retomarBloqueoCaducado = async (id, limite) =>
  IdempotencyKey.findOneAndUpdate(
    { _id: id, status: "processing", locked_at: { $lt: limite } },
    { $set: { locked_at: new Date() } },
    { new: true }
  ).lean();

const completar = async (id, responseStatus, responseBody) =>
  IdempotencyKey.updateOne(
    { _id: id },
    { $set: { status: "completed", responseStatus, responseBody } }
  );

// Si la petición falla se libera la clave, para que el cliente pueda reintentar con la misma.
const liberar = async (id) => IdempotencyKey.deleteOne({ _id: id, status: "processing" });

const eliminarDeUsuario = async (userId) => IdempotencyKey.deleteMany({ userId });

module.exports = { reservar, buscar, retomarBloqueoCaducado, completar, liberar, eliminarDeUsuario };
