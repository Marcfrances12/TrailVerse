import { Injectable, computed, inject, signal } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';
import Swal from 'sweetalert2';
import { CartApiService, OpcionesCambio, nuevaClaveIdempotencia } from '../services/cart-api.service';
import { CARRITO_VACIO, Cart } from '../models/cart.model';
import { RecursoRespuesta } from '../models/api-response';
import { OrdersApiService } from '../services/orders-api.service';
import { PedidosPendientesStore } from './pedidos-pendientes.store';
import { Order } from '../models/order.model';

/**
 * Carrito del usuario con sesión.
 *
 * El carrito vive en el servidor (colecciones Cart y CartItem), no en localStorage:
 * al cerrar sesión solo se vacía la copia en memoria y al volver a entrar se recupera tal cual.
 * AuthStore llama a cargar() / limpiar() cada vez que cambia el usuario.
 */
@Injectable({ providedIn: 'root' })
export class CartStore {
  private readonly api = inject(CartApiService);
  private readonly ordersApi = inject(OrdersApiService);
  private readonly pendientes = inject(PedidosPendientesStore);

  private readonly _carrito = signal<Cart>(CARRITO_VACIO);
  private readonly _cargando = signal(false);
  /** departureId de la línea que se está modificando, para desactivar sus botones. */
  private readonly _ocupado = signal<string | null>(null);
  private readonly _abierto = signal(false);
  /**
   * Sube SOLO al cambiar de sesión (limpiar): una respuesta de un usuario anterior no pisa el carrito.
   * Va separado de las recargas: si una recarga lo cambiase, una operación que falla y recarga
   * nunca liberaría `_ocupado` y el carrito quedaría bloqueado.
   */
  private sesion = 0;
  /** Sube en cada recarga: solo la última recarga en vuelo actualiza el carrito. */
  private ultimaCarga = 0;

  readonly carrito = this._carrito.asReadonly();
  readonly cargando = this._cargando.asReadonly();
  readonly ocupado = this._ocupado.asReadonly();
  readonly abierto = this._abierto.asReadonly();

  readonly items = computed(() => this._carrito().items);
  readonly total = computed(() => this._carrito().total);
  readonly totalItems = computed(() => this._carrito().total_items);
  readonly currency = computed(() => this._carrito().currency);
  readonly vacio = computed(() => this._carrito().items.length === 0);
  readonly hayNoDisponibles = computed(() => this._carrito().items.some((item) => !item.disponible));

  /** Plazas de una salida que ya están en el carrito (para limitar el selector del detalle). */
  cantidadDe(departureId: string): number {
    return this._carrito().items.find((item) => item.departureId === departureId)?.quantity ?? 0;
  }

  abrir(): void {
    this._abierto.set(true);
  }

  cerrar(): void {
    this._abierto.set(false);
  }

  async cargar(): Promise<void> {
    const sesion = this.sesion;
    const carga = ++this.ultimaCarga;
    const vigente = () => sesion === this.sesion && carga === this.ultimaCarga;

    this._cargando.set(true);
    try {
      const respuesta = await firstValueFrom(this.api.obtener());
      if (vigente()) this._carrito.set(respuesta.data);
    } catch {
      // El interceptor ya avisa del error; el carrito se queda como estaba.
    } finally {
      if (vigente()) this._cargando.set(false);
    }
  }

  /** Solo limpia la memoria: los datos siguen en el servidor para el próximo inicio de sesión. */
  limpiar(): void {
    this.sesion++;
    this.ultimaCarga++;
    this._carrito.set(CARRITO_VACIO);
    this._cargando.set(false);
    this._ocupado.set(null);
    this._abierto.set(false);
  }

  /**
   * Añade plazas. Si la salida ya estaba en el carrito, el servidor suma la cantidad.
   * No se envía la versión: sumar plazas no pisa cambios de otra pestaña (el servidor
   * comprueba el stock de forma atómica). La Idempotency-Key evita sumar dos veces si se reintenta.
   */
  async anadir(departureId: string, quantity = 1): Promise<boolean> {
    const clave = nuevaClaveIdempotencia();
    const ok = await this.ejecutar(departureId, this.api.anadir(departureId, quantity, { idempotencyKey: clave }));
    if (ok) this.avisar(quantity === 1 ? 'Plaza añadida al carrito' : `${quantity} plazas añadidas al carrito`);
    return ok;
  }

  /** Fija la cantidad. Con If-Match: si otra pestaña cambió el carrito, el servidor responde 409. */
  async cambiarCantidad(departureId: string, quantity: number): Promise<boolean> {
    if (quantity < 1) return this.quitar(departureId);
    return this.ejecutar(departureId, this.api.actualizar(departureId, quantity, this.opcionesConVersion()));
  }

  async quitar(departureId: string): Promise<boolean> {
    return this.ejecutar(departureId, this.api.quitar(departureId, this.opcionesConVersion()));
  }

  /** Clave nueva para esta acción + la versión del carrito que se está viendo. */
  private opcionesConVersion(): OpcionesCambio {
    return { idempotencyKey: nuevaClaveIdempotencia(), version: this._carrito().version };
  }

  async vaciar(): Promise<boolean> {
    const resultado = await Swal.fire({
      title: '¿Vaciar el carrito?',
      text: 'Se quitarán todas las salidas.',
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Sí, vaciar',
      confirmButtonColor: '#2d6a4f',
      cancelButtonText: 'Cancelar'
    });
    if (!resultado.isConfirmed) return false;
    return this.ejecutar('*', this.api.vaciar(this.opcionesConVersion()));
  }

  /**
   * Checkout: el servidor revisa el carrito y crea un pedido pendiente de pago (de momento sin descontar stock).
   * Si va bien, el carrito queda vacío. Si alguna salida ya no se puede reservar, el interceptor
   * muestra el motivo y se recarga el carrito para que el usuario vea qué líneas revisar.
   */
  async finalizarReserva(): Promise<Order | null> {
    if (this._ocupado() || this.vacio() || this.hayNoDisponibles()) return null;
    const sesion = this.sesion;
    this._ocupado.set('checkout');
    try {
      const respuesta = await firstValueFrom(
        this.ordersApi.checkout(nuevaClaveIdempotencia(), this._carrito().version)
      );
      if (sesion === this.sesion) {
        this.ultimaCarga++;
        this._carrito.set({ ...CARRITO_VACIO, version: this._carrito().version + 1 });
        this.pendientes.anadir(respuesta.data);
      }
      return respuesta.data;
    } catch {
      if (sesion === this.sesion) await this.cargar();
      return null;
    } finally {
      if (sesion === this.sesion) this._ocupado.set(null);
    }
  }

  private async ejecutar(clave: string, peticion: Observable<RecursoRespuesta<Cart>>): Promise<boolean> {
    if (this._ocupado()) return false;
    const sesion = this.sesion;
    this._ocupado.set(clave);
    try {
      const respuesta = await firstValueFrom(peticion);
      if (sesion === this.sesion) {
        this.ultimaCarga++; // una recarga más antigua que siga en vuelo ya no pisa este resultado
        this._carrito.set(respuesta.data);
      }
      return true;
    } catch {
      // El interceptor muestra el motivo (sin plazas, salida cancelada, el carrito cambió en otra
      // pestaña → CART_VERSION_CONFLICT...). Se recupera el estado real y su versión actual.
      if (sesion === this.sesion) await this.cargar();
      return false;
    } finally {
      if (sesion === this.sesion) this._ocupado.set(null);
    }
  }

  private avisar(titulo: string): void {
    Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: titulo, showConfirmButton: false, timer: 2500, timerProgressBar: true });
  }
}
