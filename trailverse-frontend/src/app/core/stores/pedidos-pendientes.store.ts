import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { OrdersApiService } from '../services/orders-api.service';
import { Order } from '../models/order.model';

/**
 * Pedidos del usuario pendientes de pago (plazas reservadas que aún no ha pagado).
 *
 * Sirve para que el usuario pueda volver a pagarlos si sale de la pantalla de pago: la cesta,
 * el panel del carrito y la barra de navegación muestran un aviso con "Completar pago".
 * AuthStore llama a cargar() / limpiar() al cambiar de sesión; el checkout y el pago lo refrescan.
 */
@Injectable({ providedIn: 'root' })
export class PedidosPendientesStore {
  private readonly api = inject(OrdersApiService);

  private readonly _pedidos = signal<Order[]>([]);
  /** Hora actual, cada segundo: los que caducan desaparecen solos y la cuenta atrás avanza. */
  private readonly _ahora = signal(Date.now());
  private sesion = 0;

  /** Pendientes que aún se pueden pagar (sin caducar), el que caduca antes primero. */
  readonly pedidos = computed(() =>
    this._pedidos()
      .filter((pedido) => pedido.status === 'pending' && (!pedido.expiresAt || new Date(pedido.expiresAt).getTime() > this._ahora()))
      .sort((a, b) => new Date(a.expiresAt ?? 0).getTime() - new Date(b.expiresAt ?? 0).getTime())
  );
  readonly hayPendientes = computed(() => this.pedidos().length > 0);
  readonly ahora = this._ahora.asReadonly();

  constructor() {
    const reloj = setInterval(() => {
      // Solo hace falta el reloj si hay algo que mostrar.
      if (this._pedidos().length) this._ahora.set(Date.now());
    }, 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(reloj));
  }

  async cargar(): Promise<void> {
    const sesion = this.sesion;
    try {
      const respuesta = await firstValueFrom(this.api.misPedidos(1, 10, 'pending'));
      if (sesion === this.sesion) {
        this._ahora.set(Date.now());
        this._pedidos.set(respuesta.data);
      }
    } catch {
      // Si falla, se queda como estaba: el aviso es una ayuda, no bloquea nada.
    }
  }

  /** Recién creado en el checkout: se añade sin esperar a recargar. */
  anadir(pedido: Order): void {
    this._ahora.set(Date.now());
    this._pedidos.update((lista) => [pedido, ...lista.filter((p) => p._id !== pedido._id)]);
  }

  /** Pagado, caducado o cancelado: deja de estar pendiente. */
  quitar(orderId: string): void {
    this._pedidos.update((lista) => lista.filter((pedido) => pedido._id !== orderId));
  }

  limpiar(): void {
    this.sesion++;
    this._pedidos.set([]);
  }

  /** "mm:ss" que quedan para pagar un pedido. */
  tiempoRestante(pedido: Order): string | null {
    if (!pedido.expiresAt) return null;
    const segundos = Math.max(0, Math.ceil((new Date(pedido.expiresAt).getTime() - this._ahora()) / 1000));
    return `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, '0')}`;
  }
}
