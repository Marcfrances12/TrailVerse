const mongoose = require("mongoose");

// Pago de un pedido. Sigue al pedido: si el pedido caduca o se cancela sin pagarse, el pago también.
// Con Stripe configurado el cobro se hace con un PaymentIntent (uno solo por pedido); sin Stripe
// el pago es simulado. Stripe solo cobra: los estados los decide siempre el backend.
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
    },
    // ── Stripe ──
    // PaymentIntent del pedido. Se crea una sola vez y se reutiliza en cada intento de pago.
    stripePaymentIntentId: {
      type: String,
      default: null
    },
    // Idempotency-Key con la que se creó el PaymentIntent en Stripe (fija por pedido).
    idempotencyKey: {
      type: String,
      default: null
    },
    // Devolución automática: Stripe cobró, pero el pedido ya estaba caducado o cancelado.
    stripeRefundId: {
      type: String,
      default: null
    },
    refundedAt: {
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

// Un PaymentIntent pertenece a un único pago (los pagos sin Stripe no entran en el índice).
paymentSchema.index(
  { stripePaymentIntentId: 1 },
  { unique: true, partialFilterExpression: { stripePaymentIntentId: { $type: "string" } } }
);

module.exports = mongoose.model("Payment", paymentSchema);
