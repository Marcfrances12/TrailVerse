const mongoose = require("mongoose");

// Línea del pedido: una salida del carrito.
// A diferencia del carrito, aquí el precio SÍ se guarda: es el que se cobró, aunque luego cambie la salida.
// También se copian los datos de la ruta y la salida para que el pedido se pueda mostrar siempre igual.
const orderItemSchema = new mongoose.Schema(
  {
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: [true, "El pedido es obligatorio"],
      index: true
    },
    departureId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Departure",
      required: [true, "La salida es obligatoria"],
      index: true
    },
    quantity: {
      type: Number,
      required: true,
      min: [1, "La cantidad debe ser al menos 1"]
    },
    // Precio unitario en el momento de la compra.
    price: {
      type: Number,
      required: [true, "El precio es obligatorio"],
      min: [0, "El precio no puede ser negativo"]
    },
    subtotal: {
      type: Number,
      required: true,
      min: 0
    },
    currency: {
      type: String,
      default: "EUR",
      enum: ["EUR"]
    },
    salida: {
      startDate: { type: Date, required: true },
      endDate: { type: Date, default: null },
      meetingPoint: { type: String, default: "" }
    },
    ruta: {
      _id: { type: mongoose.Schema.Types.ObjectId, ref: "Ruta", default: null },
      nombre: { type: String, default: "" },
      slug: { type: String, default: "" }
    }
  },
  {
    timestamps: {
      createdAt: "created_at",
      updatedAt: "updated_at"
    }
  }
);

// Una salida aparece una sola vez en cada pedido (igual que en el carrito).
orderItemSchema.index({ orderId: 1, departureId: 1 }, { unique: true });

module.exports = mongoose.model("OrderItem", orderItemSchema);
