const cartService = require("../services/cart.service");
const AppError = require("../utils/AppError");

/**
 * Versión del carrito que conoce el cliente, enviada en la cabecera If-Match.
 * Acepta 3, "3" o W/"3". Sin cabecera → null (no se comprueba la versión).
 */
function versionEsperada(req) {
  const valor = req.get("If-Match");
  if (valor === undefined || valor.trim() === "" || valor.trim() === "*") return null;

  const match = valor.trim().match(/^(?:W\/)?"?(\d{1,9})"?$/);
  if (!match) throw AppError.badRequest("La cabecera If-Match debe contener la versión del carrito");
  return Number(match[1]);
}

// La versión viaja también como ETag, el mecanismo estándar de HTTP para la concurrencia optimista.
// no-store: el carrito es personal y cambia (precios, plazas) aunque no cambie su versión, así que
// el navegador no debe guardarlo ni pedirlo con If-None-Match (un 304 mostraría datos viejos o de otro usuario).
// En los GET no se envía ETag: Express respondería 304 por su cuenta si el navegador manda If-None-Match.
function responder(res, status, carrito, message) {
  res.set("Cache-Control", "private, no-store");
  if (res.req.method !== "GET") res.set("ETag", `"${carrito.version}"`);
  res.status(status).json({ ok: true, ...(message && { message }), data: carrito });
}

const getCarrito = async (req, res, next) => {
  try {
    const carrito = await cartService.getCarrito(req.user.id);
    responder(res, 200, carrito);
  } catch (error) { next(error); }
};

const anadirItem = async (req, res, next) => {
  try {
    const carrito = await cartService.anadirItem(req.user.id, req.body, { versionEsperada: versionEsperada(req) });
    responder(res, 200, carrito, "Salida añadida al carrito");
  } catch (error) { next(error); }
};

const actualizarItem = async (req, res, next) => {
  try {
    const carrito = await cartService.actualizarItem(req.user.id, req.params.departureId, req.body, {
      versionEsperada: versionEsperada(req)
    });
    responder(res, 200, carrito, "Cantidad actualizada");
  } catch (error) { next(error); }
};

const quitarItem = async (req, res, next) => {
  try {
    const carrito = await cartService.quitarItem(req.user.id, req.params.departureId, {
      versionEsperada: versionEsperada(req)
    });
    responder(res, 200, carrito, "Salida eliminada del carrito");
  } catch (error) { next(error); }
};

const vaciar = async (req, res, next) => {
  try {
    const carrito = await cartService.vaciar(req.user.id, { versionEsperada: versionEsperada(req) });
    responder(res, 200, carrito, "Carrito vaciado");
  } catch (error) { next(error); }
};

module.exports = { getCarrito, anadirItem, actualizarItem, quitarItem, vaciar, versionEsperada };
