const mongoose = require("mongoose");

// Billete de la reserva: se emite cuando el pedido se paga y es lo que el cliente ve en su perfil.
// Uno por pedido (índice único en orderId), así pagar dos veces nunca genera dos billetes.
const ESTADOS_TICKET = ["pending", "issued"];

const bookingTicketSchema = new mongoose.Schema(
  {
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: [true, "El pedido es obligatorio"],
      unique: true
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "El usuario es obligatorio"],
      index: true
    },
    // Localizador que ve el cliente, p. ej. TV-8F3K2A9Q.
    code: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true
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
    status: {
      type: String,
      enum: ESTADOS_TICKET,
      default: "pending",
      index: true
    },
    issuedAt: {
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

module.exports = mongoose.model("BookingTicket", bookingTicketSchema);
