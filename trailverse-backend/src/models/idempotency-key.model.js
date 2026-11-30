const mongoose = require("mongoose");

// Cuánto tiempo se recuerda una Idempotency-Key. Pasado este tiempo MongoDB borra el registro (índice TTL).
const TTL_SEGUNDOS = 24 * 60 * 60;

/**
 * Registro de una petición con cabecera Idempotency-Key.
 *
 * - processing: la primera petición con esa clave se está ejecutando.
 * - completed:  ya terminó; se guarda la respuesta para devolverla tal cual si la petición se repite.
 *
 * La clave es por usuario: dos usuarios pueden usar la misma clave sin interferir.
 */
const idempotencyKeySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    key: {
      type: String,
      required: true,
      trim: true
    },
    method: {
      type: String,
      required: true
    },
    path: {
      type: String,
      required: true
    },
    // Huella (SHA-256) de método + ruta + body: detecta si se reutiliza la clave con otra petición.
    requestHash: {
      type: String,
      required: true
    },
    status: {
      type: String,
      enum: ["processing", "completed"],
      default: "processing"
    },
    responseStatus: {
      type: Number,
      default: null
    },
    responseBody: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    // Cuándo se bloqueó la clave por última vez (para liberar bloqueos de peticiones que murieron a medias).
    locked_at: {
      type: Date,
      default: Date.now
    }
  },
  {
    timestamps: {
      createdAt: "created_at",
      updatedAt: "updated_at"
    }
  }
);

// Una clave solo puede existir una vez por usuario: es lo que hace que dos peticiones iguales
// simultáneas no se ejecuten dos veces (la segunda choca con el índice).
idempotencyKeySchema.index({ userId: 1, key: 1 }, { unique: true });
idempotencyKeySchema.index({ created_at: 1 }, { expireAfterSeconds: TTL_SEGUNDOS });

module.exports = mongoose.model("IdempotencyKey", idempotencyKeySchema);
module.exports.TTL_SEGUNDOS = TTL_SEGUNDOS;
