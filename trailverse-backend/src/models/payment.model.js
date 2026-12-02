const mongoose = require("mongoose");

// Pago de un pedido. De momento no hay pasarela: el pago es simulado y solo cambia el estado.
// Sigue al pedido: si el pedido caduca o se cancela sin pagarse, el pago también.
const ESTADOS_PAGO = ["pending", "paid", "expired", "cancelled"];

const paymentSchema = new mongoose.Schema(
  {
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: [true, "El pedido es obligatorio"],
      unique: true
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
    method: {
      type: String,
      default: "simulado"
    },
    status: {
      type: String,
      enum: ESTADOS_PAGO,
      default: "pending"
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

module.exports = mongoose.model("Payment", paymentSchema);
