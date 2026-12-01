const crypto = require("crypto");
const cartRepo = require("../repos/cart.repo");
const ordersRepo = require("../repos/orders.repo");
const cartService = require("./cart.service");
const ordersService = require("./orders.service");
const AppError = require("../utils/AppError");
const transaccion = require("../utils/transaccion");
const { validarConZod } = require("../utils/validar");
const { orderIdParamSchema } = require("../validators/orders.validator");

const MENSAJES = {
  usuarioNoValido: "Tu cuenta no puede hacer reservas",
  carritoVacio: "Tu carrito está vacío",
  lineasNoValidas: "Hay salidas de tu carrito que no se pueden reservar. Revísalas antes de continuar.",
  sinPlazas: "Alguna salida se ha quedado sin plazas mientras finalizabas la reserva. Revisa tu carrito.",
  noPagable: "Este pedido no se puede pagar"
};

const redondear = (importe) => Math.round(importe * 100) / 100;

/**
 * De momento el checkout NO descuenta stock: solo comprueba que hay plazas suficientes.
 * La lógica para reservar las plazas (descuento atómico + deshacer si falla) ya está hecha:
 * en una próxima versión basta con poner esto a true (y añadir la caducidad de los pedidos
 * pendientes que nunca se pagan, para devolver sus plazas).
 */
const CONFIG = { descontarStock: false };

function conflicto(mensaje, codigo, details = null) {
  const error = AppError.conflict(mensaje);
  error.codigo = codigo;
  if (details) error.details = details;
  return error;
}

/**
 * Revisa todas las líneas del carrito y devuelve las que se pueden reservar.
 * Si alguna no se puede, lanza un 409 con el motivo de cada una (details), para que el
 * cliente sepa exactamente qué revisar.
 */
function validarLineas(items) {
  const ahora = new Date();
  const problemas = [];

  for (const item of items) {
    const salida = item.departureId;
    if (!salida) {
      problemas.push({ campo: "departureId", mensaje: cartService.MENSAJES.noDisponible });
      continue;
    }
    const motivo =
      cartService.motivoNoDisponible(salida, ahora) ??
      (item.quantity > salida.stock ? `Solo quedan ${salida.stock} plazas para esta salida` : null);
    const nombre = salida.rutaId && typeof salida.rutaId === "object" ? salida.rutaId.nombre : null;
    if (motivo) problemas.push({ campo: String(salida._id), mensaje: nombre ? `${nombre}: ${motivo}` : motivo });
  }

  if (problemas.length) throw conflicto(MENSAJES.lineasNoValidas, "CHECKOUT_INVALID_ITEMS", problemas);
}

function lineasDePedido(items) {
  return items.map((item) => {
    const salida = item.departureId;
    const ruta = salida.rutaId;
    const price = redondear(salida.price.amount);
    return {
      departureId: salida._id,
      quantity: item.quantity,
      price,
      subtotal: redondear(price * item.quantity),
      currency: cartService.MONEDA,
      salida: {
        startDate: salida.startDate,
        endDate: salida.endDate ?? null,
        meetingPoint: salida.meetingPoint ?? ""
      },
      ruta: { _id: ruta._id, nombre: ruta.nombre ?? "", slug: ruta.slug ?? "" }
    };
  });
}

/**
 * Checkout: convierte el carrito en un pedido pendiente de pago.
 *
 * 1. Valida el usuario (existe, activo, no borrado).
 * 2. Valida el carrito (existe, no está vacío y, si llega If-Match, no ha cambiado en otra pestaña).
 * 3. Valida cada línea (salida reservable y con plazas suficientes).
 * 4. Reserva las plazas (descuenta stock de forma atómica). Desactivado por ahora: ver CONFIG.
 * 5. Crea Order (pending), OrderItems y Payment (pending).
 * 6. Vacía el carrito.
 *
 * Con transacción (replica set) todo es "todo o nada". Sin ella (standalone) se deshace a mano
 * lo que se hubiera hecho si algo falla a mitad.
 */
async function checkout(userId, { versionEsperada = null } = {}) {
  const orderId = await transaccion.conTransaccion(async (session) => {
    const usuario = await ordersRepo.usuarioActivo(userId, session);
    if (!usuario) throw AppError.forbidden(MENSAJES.usuarioNoValido);

    const carrito = await cartRepo.carritoDeUsuario(userId, session);
    if (!carrito) throw conflicto(MENSAJES.carritoVacio, "CART_EMPTY");
    await cartService.bloquear(carrito._id, versionEsperada, session);

    const items = await cartRepo.itemsDeCarrito(carrito._id, session);
    if (!items.length) throw conflicto(MENSAJES.carritoVacio, "CART_EMPTY");
    validarLineas(items);

    const lineas = lineasDePedido(items);
    const amount = redondear(lineas.reduce((suma, linea) => suma + linea.subtotal, 0));
    const totalItems = lineas.reduce((suma, linea) => suma + linea.quantity, 0);

    const reservadas = [];
    let pedido = null;
    try {
      for (const linea of CONFIG.descontarStock ? lineas : []) {
        const ok = await ordersRepo.reservarPlazas(linea.departureId, linea.quantity, session);
        if (!ok) throw conflicto(MENSAJES.sinPlazas, "CHECKOUT_NO_STOCK");
        reservadas.push(linea);
      }

      pedido = await ordersRepo.crearPedido(
        { userId, amount, currency: cartService.MONEDA, totalItems, status: "pending" },
        session
      );
      await ordersRepo.crearLineas(lineas.map((linea) => ({ ...linea, orderId: pedido._id })), session);
      await ordersRepo.crearPago(
        { orderId: pedido._id, amount, currency: cartService.MONEDA, status: "pending" },
        session
      );
      await cartRepo.vaciar(carrito._id, session);
    } catch (error) {
      // Con transacción, MongoDB lo deshace todo. Sin ella, se devuelven las plazas y se borra el pedido.
      if (!session) await deshacer(reservadas, pedido);
      throw error;
    }

    return pedido._id;
  });

  return ordersService.getPedidoDeUsuario(userId, String(orderId));
}

async function deshacer(reservadas, pedido) {
  try {
    await Promise.all(reservadas.map((linea) => ordersRepo.liberarPlazas(linea.departureId, linea.quantity)));
    if (pedido) await ordersRepo.eliminarPedidoCompleto(pedido._id);
  } catch (error) {
    console.error("[checkout] No se pudo deshacer un checkout fallido:", error.message);
  }
}

// Localizador del billete: TV- y 8 caracteres sin los que se confunden (0/O, 1/I/L).
const ALFABETO = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function generarCodigo() {
  const bytes = crypto.randomBytes(8);
  let codigo = "TV-";
  for (const byte of bytes) codigo += ALFABETO[byte % ALFABETO.length];
  return codigo;
}

const INTENTOS_CODIGO = 3;

/**
 * Pago simulado (no hay pasarela): marca el pedido y el pago como "paid" y emite el billete.
 *
 * Es idempotente: pagar un pedido ya pagado no falla ni crea otro billete. Además, cada paso se
 * puede repetir sin efectos extra (pago: solo si estaba pending; billete: upsert por orderId), así
 * que si un pago se quedara a medias sin transacción, repetirlo lo completa.
 */
async function pagar(userId, orderId) {
  const id = validarConZod(orderIdParamSchema, { id: orderId }, "params").id;

  for (let intento = 1; ; intento++) {
    try {
      await transaccion.conTransaccion(async (session) => {
        const pedido = await ordersRepo.pedidoDeUsuario(id, userId, session);
        if (!pedido) throw AppError.notFound(ordersService.MENSAJE_NO_ENCONTRADO);
        if (pedido.status !== "pending" && pedido.status !== "paid") throw AppError.conflict(MENSAJES.noPagable);

        const fecha = new Date();
        if (pedido.status === "pending") await ordersRepo.marcarPedidoPagado(id, fecha, session);
        await ordersRepo.marcarPagoPagado(id, fecha, session);
        await ordersRepo.emitirTicket(
          { orderId: id, userId, amount: pedido.amount, currency: pedido.currency, code: generarCodigo(), fecha },
          session
        );
      });
      break;
    } catch (error) {
      // Dos pagos simultáneos del mismo pedido: el otro ya emitió el billete, no hay nada más que hacer.
      if (error?.code === 11000 && error?.keyPattern?.orderId) break;
      // Choque (muy improbable) con el localizador de otro billete: se reintenta con otro código.
      const choqueCodigo = error?.code === 11000 && error?.keyPattern?.code;
      if (!choqueCodigo || intento >= INTENTOS_CODIGO) throw error;
    }
  }

  return ordersService.getPedidoDeUsuario(userId, id);
}

module.exports = { checkout, pagar, generarCodigo, MENSAJES, CONFIG };
