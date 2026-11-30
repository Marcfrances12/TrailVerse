const assert = require("node:assert/strict");
const test = require("node:test");
const integrity = require("../src/services/integrity.service");
const usersRepo = require("../src/repos/users.repo");
const profilesRepo = require("../src/repos/profiles.repo");
const likesRepo = require("../src/repos/likes.repo");
const commentsRepo = require("../src/repos/comments.repo");
const cartRepo = require("../src/repos/cart.repo");
const idempotencyRepo = require("../src/repos/idempotency-keys.repo");
const usersService = require("../src/services/users.service");

function simularBorrado({
  alBorrarUsuario,
  alBorrarPerfil,
  alBorrarLikes = async () => {},
  alBorrarComentarios = async () => {},
  alBorrarCarrito = async () => {}
}) {
  const originals = {
    comprobar: integrity.comprobarBorradoDefinitivo,
    adminRestante: integrity.exigirOtroAdminActivo,
    hardDelete: usersRepo.hardDelete,
    deleteForUser: profilesRepo.deleteForUser,
    eliminarLikes: likesRepo.eliminarDeUsuario,
    eliminarComentarios: commentsRepo.eliminarDeUsuario,
    eliminarCarrito: cartRepo.eliminarDeUsuario,
    eliminarClaves: idempotencyRepo.eliminarDeUsuario
  };
  idempotencyRepo.eliminarDeUsuario = async () => {};

  integrity.comprobarBorradoDefinitivo = async () => {};
  integrity.exigirOtroAdminActivo = async () => {};
  usersRepo.hardDelete = alBorrarUsuario;
  profilesRepo.deleteForUser = alBorrarPerfil;
  likesRepo.eliminarDeUsuario = alBorrarLikes;
  commentsRepo.eliminarDeUsuario = alBorrarComentarios;
  cartRepo.eliminarDeUsuario = alBorrarCarrito;

  return () => {
    integrity.comprobarBorradoDefinitivo = originals.comprobar;
    integrity.exigirOtroAdminActivo = originals.adminRestante;
    usersRepo.hardDelete = originals.hardDelete;
    profilesRepo.deleteForUser = originals.deleteForUser;
    likesRepo.eliminarDeUsuario = originals.eliminarLikes;
    commentsRepo.eliminarDeUsuario = originals.eliminarComentarios;
    cartRepo.eliminarDeUsuario = originals.eliminarCarrito;
    idempotencyRepo.eliminarDeUsuario = originals.eliminarClaves;
  };
}

test("el borrado definitivo elimina primero el usuario y después su perfil, sus likes, sus comentarios y su carrito", async () => {
  const llamadas = [];
  const restaurar = simularBorrado({
    alBorrarUsuario: async (id) => {
      llamadas.push("usuario");
      return { _id: id };
    },
    alBorrarPerfil: async () => {
      llamadas.push("perfil");
    },
    alBorrarLikes: async () => {
      llamadas.push("likes");
    },
    alBorrarComentarios: async () => {
      llamadas.push("comentarios");
    },
    alBorrarCarrito: async () => {
      llamadas.push("carrito");
    }
  });

  try {
    await usersService.hardDeleteUser("65a000000000000000000001");
    assert.deepEqual(llamadas, ["usuario", "perfil", "likes", "comentarios", "carrito"]);
  } finally {
    restaurar();
  }
});

test("si el usuario no existe no se tocan su perfil ni sus likes", async () => {
  let perfilBorrado = false;
  let likesBorrados = false;
  let comentariosBorrados = false;
  const restaurar = simularBorrado({
    alBorrarUsuario: async () => null,
    alBorrarPerfil: async () => {
      perfilBorrado = true;
    },
    alBorrarLikes: async () => {
      likesBorrados = true;
    },
    alBorrarComentarios: async () => {
      comentariosBorrados = true;
    }
  });

  try {
    await assert.rejects(usersService.hardDeleteUser("65a000000000000000000001"));
    assert.equal(perfilBorrado, false);
    assert.equal(likesBorrados, false);
    assert.equal(comentariosBorrados, false);
  } finally {
    restaurar();
  }
});
