const mongoose = require("mongoose");

// Pedido: lo que había en el carrito en el momento del checkout.
// Nace "pending" (plazas reservadas, falta pagar) y pasa a "paid" al pagarse.
const ESTADOS_PEDIDO = ["pending", "paid", "cancelled"];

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
    paidAt: {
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

module.exports = mongoose.model("Order", orderSchema);
