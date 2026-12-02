const crypto = require("crypto");
const cartRepo = require("../repos/cart.repo");
const ordersRepo = require("../repos/orders.repo");
const cartService = require("./cart.service");
const ordersService = require("./orders.service");
const expiracion = require("./order-expiration.service");
const AppError = require("../utils/AppError");
const transaccion = require("../utils/transaccion");
const { validarConZod } = require("../utils/validar");
const { orderIdParamSchema } = require("../validators/orders.validator");

const MENSAJES = {
  usuarioNoValido: "Tu cuenta no puede hacer reservas",
  carritoVacio: "Tu carrito está vacío",
  lineasNoValidas: "Hay salidas de tu carrito que no se pueden reservar. Revísalas antes de continuar.",
  sinPlazas: "Alguna salida se ha quedado sin plazas mientras finalizabas la reserva. Revisa tu carrito.",
  demasiadosPendientes: "Tienes demasiados pedidos pendientes de pago. Págalos o espera a que caduquen antes de hacer otro.",
  noPagable: "Este pedido no se puede pagar",
  caducado: "El tiempo para pagar este pedido ha terminado y las plazas se han liberado. Vuelve a añadirlas al carrito.",
  yaCaducado: "Este pedido caducó sin pagarse y sus plazas se liberaron. Vuelve a añadirlas al carrito.",
  cancelado: "Este pedido se canceló porque alguna salida dejó de estar disponible.",
  salidaNoDisponible: "Alguna salida del pedido ya no está disponible, así que no se puede cobrar. Hemos cancelado el pedido y liberado las plazas.",
  pagoNoValido: "El pago de este pedido no es válido"
};

// Pedidos pendientes (sin caducar) que puede tener un usuario a la vez: evita que alguien
// acapare plazas haciendo checkouts sin pagar.
const MAX_PENDIENTES_POR_USUARIO = 3;

const redondear = (importe) => Math.round(importe * 100) / 100;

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
 * 1. Valida el usuario (existe, activo, no borrado) y que no acumule demasiados pedidos sin pagar.
 * 2. Valida el carrito (existe, no está vacío y, si llega If-Match, no ha cambiado en otra pestaña).
 * 3. Valida cada línea (salida reservable y con plazas suficientes).
 * 4. Reserva las plazas: descuenta el stock de forma atómica (stock >= cantidad en el filtro).
 * 5. Crea Order (pending, caduca en ORDER_EXPIRATION_MINUTES), OrderItems y Payment (pending).
 * 6. Vacía el carrito.
 *
 * Con transacción (replica set) todo es "todo o nada". Sin ella (standalone) se deshace a mano
 * lo que se hubiera hecho si algo falla a mitad.
 */
async function checkout(userId, { versionEsperada = null } = {}) {
  const orderId = await transaccion.conTransaccion(async (session) => {
    const usuario = await ordersRepo.usuarioActivo(userId, session);
    if (!usuario) throw AppError.forbidden(MENSAJES.usuarioNoValido);

    const ahora = new Date();
    const pendientes = await ordersRepo.contarPendientesVigentes(userId, ahora, session);
    if (pendientes >= MAX_PENDIENTES_POR_USUARIO) {
      throw conflicto(MENSAJES.demasiadosPendientes, "TOO_MANY_PENDING_ORDERS");
    }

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
      for (const linea of lineas) {
        const ok = await ordersRepo.reservarPlazas(linea.departureId, linea.quantity, session);
        if (!ok) throw conflicto(MENSAJES.sinPlazas, "CHECKOUT_NO_STOCK");
        reservadas.push(linea);
      }

      pedido = await ordersRepo.crearPedido(
        {
          userId,
          amount,
          currency: cartService.MONEDA,
          totalItems,
          status: "pending",
          stockReservado: true,
          expiresAt: expiracion.fechaDeCaducidad(ahora)
        },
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

const INTENTOS = 3;

/**
 * Comprueba, dentro de la transacción del pago, si el pedido se puede cobrar.
 * Devuelve:
 * - { accion: "pagar", pedido }      → todo correcto.
 * - { accion: "yaPagado", pedido }   → ya estaba pagado (pago idempotente).
 * - { accion: "caducar" }            → ha pasado expiresAt: hay que caducarlo.
 * - { accion: "cancelar", detalles } → alguna salida ya no está disponible.
 * Caducar y cancelar se hacen FUERA de esta transacción: si se hicieran dentro, el error que se
 * lanza después la desharía y las plazas no se liberarían.
 */
async function revisarPedidoParaPago(id, userId, ahora, session) {
  const pedido = await ordersRepo.pedidoDeUsuario(id, userId, session);
  if (!pedido) throw AppError.notFound(ordersService.MENSAJE_NO_ENCONTRADO);

  if (pedido.status === "paid") return { accion: "yaPagado", pedido };
  if (pedido.status === "expired") throw conflicto(MENSAJES.yaCaducado, "ORDER_EXPIRED");
  if (pedido.status === "cancelled") throw conflicto(MENSAJES.cancelado, "ORDER_CANCELLED");
  if (pedido.status !== "pending") throw AppError.conflict(MENSAJES.noPagable);

  if (pedido.expiresAt && new Date(pedido.expiresAt) <= ahora) return { accion: "caducar" };

  const usuario = await ordersRepo.usuarioActivo(userId, session);
  if (!usuario) throw AppError.forbidden(MENSAJES.usuarioNoValido);

  const [pago] = await ordersRepo.pagosDePedidos([id], session);
  if (!pago || pago.status !== "pending" || pago.amount !== pedido.amount) {
    throw conflicto(MENSAJES.pagoNoValido, "PAYMENT_INVALID");
  }

  // Las plazas ya están reservadas, pero la salida puede haberse cancelado, borrado o haber pasado
  // su fecha desde el checkout: entonces no se cobra.
  const lineas = await ordersRepo.lineasDePedidos([id], session);
  if (!lineas.length) throw AppError.conflict(MENSAJES.noPagable);
  const salidas = await ordersRepo.salidasPorIds(lineas.map((linea) => linea.departureId), session);
  const porId = new Map(salidas.map((salida) => [String(salida._id), salida]));

  const detalles = [];
  for (const linea of lineas) {
    const salida = porId.get(String(linea.departureId));
    let motivo = null;
    if (!salida || !salida.isActive || salida.deleted_at) motivo = cartService.MENSAJES.noDisponible;
    else if (salida.status === "cancelled") motivo = cartService.MENSAJES.noAbierta;
    else if (new Date(salida.startDate) < ahora) motivo = cartService.MENSAJES.pasada;
    if (motivo) {
      const nombre = linea.ruta?.nombre;
      detalles.push({ campo: String(linea.departureId), mensaje: nombre ? `${nombre}: ${motivo}` : motivo });
    }
  }
  if (detalles.length) return { accion: "cancelar", detalles };

  return { accion: "pagar", pedido };
}

/**
 * Pago simulado (no hay pasarela): pending → paid, el pago → paid y se emite el billete.
 *
 * Antes de cobrar se valida todo (revisarPedidoParaPago): que el pedido es del usuario, que sigue
 * pending y no ha caducado, que el usuario sigue activo, que el pago cuadra y que las salidas
 * siguen disponibles.
 * - Caducado → se cierra como "expired", se devuelven las plazas y responde 409 ORDER_EXPIRED.
 * - Salida no disponible → se cierra como "cancelled", se devuelven las plazas y 409 ORDER_CANCELLED.
 *
 * Es idempotente: pagar un pedido ya pagado no falla ni crea otro billete. Cada paso se puede
 * repetir sin efectos extra (pago: solo si estaba pending; billete: upsert por orderId).
 */
async function pagar(userId, orderId) {
  const id = validarConZod(orderIdParamSchema, { id: orderId }, "params").id;

  for (let intento = 1; ; intento++) {
    let resultado;
    try {
      resultado = await transaccion.conTransaccion(async (session) => {
        const ahora = new Date();
        const revision = await revisarPedidoParaPago(id, userId, ahora, session);
        if (revision.accion === "caducar" || revision.accion === "cancelar") return revision;

        const pedido = revision.pedido;
        if (revision.accion === "pagar") {
          // Atómico: solo pasa a paid si sigue pending y sin caducar.
          const pagado = await ordersRepo.marcarPedidoPagado(id, ahora, session);
          // Entre la lectura y la escritura ha caducado o lo ha cerrado/pagado otro proceso.
          if (!pagado) return { accion: "reintentar" };
        }
        await ordersRepo.marcarPagoPagado(id, ahora, session);
        await ordersRepo.emitirTicket(
          { orderId: id, userId, amount: pedido.amount, currency: pedido.currency, code: generarCodigo(), fecha: ahora },
          session
        );
        return { accion: "pagado" };
      });
    } catch (error) {
      // Dos pagos simultáneos del mismo pedido: el otro ya emitió el billete, no hay nada más que hacer.
      if (error?.code === 11000 && error?.keyPattern?.orderId) break;
      // Choque (muy improbable) con el localizador de otro billete: se reintenta con otro código.
      const choqueCodigo = error?.code === 11000 && error?.keyPattern?.code;
      if (!choqueCodigo || intento >= INTENTOS) throw error;
      continue;
    }

    if (resultado.accion === "caducar") {
      await expiracion.cerrarPedido(id, "expired");
      throw conflicto(MENSAJES.caducado, "ORDER_EXPIRED");
    }
    if (resultado.accion === "cancelar") {
      await expiracion.cerrarPedido(id, "cancelled");
      throw conflicto(MENSAJES.salidaNoDisponible, "ORDER_CANCELLED", resultado.detalles);
    }
    if (resultado.accion === "reintentar") {
      // Se vuelve a revisar con el estado real (pagado por otro, caducado...).
      if (intento < INTENTOS) continue;
      throw AppError.conflict(MENSAJES.noPagable);
    }
    break;
  }

  return ordersService.getPedidoDeUsuario(userId, id);
}

module.exports = { checkout, pagar, generarCodigo, MENSAJES, MAX_PENDIENTES_POR_USUARIO };
