const { z } = require("zod");

const LIMITE_POR_DEFECTO = 10;
const LIMITE_MAXIMO = 50;

const objectId = (campo) =>
  z.string({ error: `${campo} es obligatorio` }).trim().regex(/^[a-f\d]{24}$/i, { error: `${campo} no es un ID válido` });

const entero = (campo, { min, max, defecto }) =>
  z.preprocess(
    (valor) => (valor === undefined || valor === "" ? defecto : valor),
    z.coerce
      .number({ error: `${campo} debe ser un número entero` })
      .int({ error: `${campo} debe ser un número entero` })
      .min(min, { error: `${campo} debe ser al menos ${min}` })
      .max(max, { error: `${campo} no puede superar ${max}` })
  );

const vacioAUndefined = (valor) => (valor === "" ? undefined : valor);

const orderIdParamSchema = z.object({ id: objectId("El pedido") });

const paginaQuerySchema = z.object({
  page: entero("page", { min: 1, max: 10000, defecto: 1 }),
  limit: entero("limit", { min: 1, max: LIMITE_MAXIMO, defecto: LIMITE_POR_DEFECTO })
});

// Mis pedidos: se puede pedir solo los de un estado (p. ej. ?status=pending para "pendientes de pago").
const misPedidosQuerySchema = paginaQuerySchema.extend({
  status: z.preprocess(vacioAUndefined, z.enum(["pending", "paid", "expired", "cancelled"]).optional())
});

const listarPedidosAdminQuerySchema = paginaQuerySchema.extend({
  status: z.preprocess(vacioAUndefined, z.enum(["pending", "paid", "expired", "cancelled"]).optional()),
  userId: z.preprocess(vacioAUndefined, objectId("userId").optional())
});

const listarTicketsAdminQuerySchema = paginaQuerySchema.extend({
  status: z.preprocess(vacioAUndefined, z.enum(["pending", "issued"]).optional()),
  userId: z.preprocess(vacioAUndefined, objectId("userId").optional()),
  code: z.preprocess(vacioAUndefined, z.string().trim().toUpperCase().max(20).optional())
});

module.exports = {
  orderIdParamSchema,
  paginaQuerySchema,
  misPedidosQuerySchema,
  listarPedidosAdminQuerySchema,
  listarTicketsAdminQuerySchema
};
