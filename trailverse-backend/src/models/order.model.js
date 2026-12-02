const mongoose = require("mongoose");

// Pedido: lo que había en el carrito en el momento del checkout.
// Ciclo de vida:
//   pending  → plazas reservadas (stock descontado), falta pagar. Caduca en expiresAt.
//   paid     → pagado: se ha emitido el billete.
//   expired  → no se pagó a tiempo: se devolvieron las plazas.
//   cancelled→ no se pudo pagar porque alguna salida dejó de estar disponible: se devolvieron las plazas.
const ESTADOS_PEDIDO = ["pending", "paid", "expired", "cancelled"];

const orderSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "El usuario es obligatorio"],
      index: true
    },
    amount: {
      type: Number,
      required: [true, "El importe es obligatorio"],
      min: [0, "El importe no puede ser negativo"]
    },
    currency: {
      type: String,
      default: "EUR",
      enum: ["EUR"]
    },
    // Total de plazas del pedido (suma de las cantidades de sus líneas).
    totalItems: {
      type: Number,
      required: true,
      min: 1
    },
    status: {
      type: String,
      enum: ESTADOS_PEDIDO,
      default: "pending",
      index: true
    },
    // Hasta cuándo se puede pagar. Pasado este momento el pedido caduca y libera sus plazas.
    expiresAt: {
      type: Date,
      default: null
    },
    // true si al crear el pedido se descontó el stock: solo entonces hay que devolverlo al cerrarlo.
    // (Los pedidos creados cuando el checkout aún no descontaba stock no lo tienen.)
    stockReservado: {
      type: Boolean,
      default: false
    },
    paidAt: {
      type: Date,
      default: null
    },
    // Cuándo pasó a expired o cancelled.
    closedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: {
      createdAt: "created_at",
      updatedAt: "updated_at"
    }
  }
);

orderSchema.index({ userId: 1, created_at: -1 });
// Para encontrar rápido los pedidos pendientes que ya han caducado.
orderSchema.index({ status: 1, expiresAt: 1 });

module.exports = mongoose.model("Order", orderSchema);
