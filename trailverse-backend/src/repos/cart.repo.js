const Cart = require("../models/cart.model");
const CartItem = require("../models/cart-item.model");
const Departure = require("../models/departure.model");

/**
 * Todas las funciones que escriben aceptan `session`: si llega una, la consulta forma parte de
 * esa transacción; si es null (MongoDB standalone), se ejecuta como una operación normal.
 */

const CAMPOS_SALIDA = "rutaId startDate endDate meetingPoint price stock status isActive deleted_at";
const CAMPOS_RUTA = "nombre slug coverImage status isActive deleted_at";

const carritoDeUsuario = async (userId, session = null) =>
  Cart.findOne({ userId }).session(session).lean();

// Devuelve el carrito del usuario y lo crea si aún no tiene (upsert).
const obtenerOCrearCarrito = async (userId, session = null) => {
  try {
    return await Cart.findOneAndUpdate(
      { userId },
      { $setOnInsert: { userId, version: 0 } },
      { upsert: true, new: true, session }
    ).lean();
  } catch (error) {
    // Sin transacción, dos upserts simultáneos pueden chocar con el índice único: el segundo lee el creado.
    // Dentro de una transacción el error aborta la transacción y withTransaction la reintenta.
    if (error?.code === 11000 && !session) return carritoDeUsuario(userId);
    throw error;
  }
};

/**
 * "Bloquea" el carrito: sube su versión de forma atómica.
 * - Con versionEsperada, solo actualiza si la versión coincide (concurrencia optimista).
 * - Dentro de una transacción, escribir este documento hace que otra transacción que también
 *   lo escriba choque (write conflict) y se reintente después: las operaciones sobre un mismo
 *   carrito se serializan.
 * Devuelve null si la versión no coincide.
 */
const bloquearCarrito = async (cartId, versionEsperada = null, session = null) => {
  const filtro = { _id: cartId };
  if (versionEsperada === 0) {
    // Los carritos creados antes de existir el campo no lo tienen: cuentan como versión 0.
    filtro.$or = [{ version: 0 }, { version: { $exists: false } }];
  } else if (versionEsperada !== null && versionEsperada !== undefined) {
    filtro.version = versionEsperada;
  }
  return Cart.findOneAndUpdate(filtro, { $inc: { version: 1 } }, { new: true, session }).lean();
};

// Salida con su ruta, para comprobar si se puede reservar.
const salidaParaCarrito = async (departureId, session = null) =>
  Departure.findById(departureId)
    .select(CAMPOS_SALIDA)
    .populate({ path: "rutaId", select: CAMPOS_RUTA })
    .session(session)
    .lean();

// Líneas del carrito con la salida y su ruta, en el orden en que se añadieron.
const itemsDeCarrito = async (cartId, session = null) =>
  CartItem.find({ cartId })
    .sort({ created_at: 1 })
    .populate({
      path: "departureId",
      select: CAMPOS_SALIDA,
      populate: { path: "rutaId", select: CAMPOS_RUTA }
    })
    .session(session)
    .lean();

const buscarItem = async (cartId, departureId, session = null) =>
  CartItem.findOne({ cartId, departureId }).session(session).lean();

const crearItem = async (cartId, departureId, quantity, session = null) => {
  const [item] = await CartItem.create([{ cartId, departureId, quantity }], { session });
  return item.toObject();
};

/**
 * Suma plazas SOLO si el resultado no supera el stock. La comprobación va en el filtro,
 * así que es atómica: dos peticiones simultáneas no pueden pasarse del stock.
 * Devuelve null si no hay sitio (o si la línea no existe).
 */
const incrementarSiHayStock = async (cartId, departureId, cantidad, stock, session = null) =>
  CartItem.findOneAndUpdate(
    { cartId, departureId, quantity: { $lte: stock - cantidad } },
    { $inc: { quantity: cantidad } },
    { new: true, runValidators: true, session }
  ).lean();

const fijarCantidad = async (cartId, departureId, quantity, session = null) =>
  CartItem.findOneAndUpdate(
    { cartId, departureId },
    { $set: { quantity } },
    { new: true, runValidators: true, session }
  ).lean();

const eliminarItem = async (cartId, departureId, session = null) =>
  CartItem.findOneAndDelete({ cartId, departureId }, { session }).lean();

const eliminarItemsPorIds = async (ids) => {
  if (!ids.length) return;
  await CartItem.deleteMany({ _id: { $in: ids } });
};

const vaciar = async (cartId, session = null) => CartItem.deleteMany({ cartId }, { session });

// Al borrar definitivamente un usuario se borran su carrito y sus líneas.
const eliminarDeUsuario = async (userId) => {
  const carrito = await carritoDeUsuario(userId);
  if (!carrito) return;
  await CartItem.deleteMany({ cartId: carrito._id });
  await Cart.deleteOne({ _id: carrito._id });
};

// Al borrar definitivamente una salida desaparece de todos los carritos.
const eliminarDeDeparture = async (departureId) => CartItem.deleteMany({ departureId });

module.exports = {
  carritoDeUsuario,
  obtenerOCrearCarrito,
  bloquearCarrito,
  salidaParaCarrito,
  itemsDeCarrito,
  buscarItem,
  crearItem,
  incrementarSiHayStock,
  fijarCantidad,
  eliminarItem,
  eliminarItemsPorIds,
  vaciar,
  eliminarDeUsuario,
  eliminarDeDeparture
};
