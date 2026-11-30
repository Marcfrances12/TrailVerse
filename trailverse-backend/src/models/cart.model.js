const mongoose = require("mongoose");

// Carrito de un usuario. Cada usuario tiene como máximo uno: se crea al añadir la primera salida
// y se conserva entre sesiones (vive en la base de datos, no en el navegador).
const cartSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "El usuario es obligatorio"],
      unique: true
    },
    // Control de concurrencia optimista: sube en cada cambio del carrito. El cliente envía la versión
    // que tiene (cabecera If-Match) y si no coincide es que otra pestaña lo ha cambiado → 409.
    // Además, escribir siempre en este documento hace que dos transacciones sobre el mismo carrito
    // choquen (write conflict) y MongoDB las ejecute de una en una.
    version: {
      type: Number,
      default: 0,
      min: 0
    }
  },
  {
    timestamps: {
      createdAt: "created_at",
      updatedAt: "updated_at"
    }
  }
);

module.exports = mongoose.model("Cart", cartSchema);
