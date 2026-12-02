import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import Swal from 'sweetalert2';
import { OrdersApiService } from '../../../../core/services/orders-api.service';
import { PedidosPendientesStore } from '../../../../core/stores/pedidos-pendientes.store';
import { nuevaClaveIdempotencia } from '../../../../core/services/cart-api.service';
import { CLASES_ESTADO, ETIQUETAS_PEDIDO, Order } from '../../../../core/models/order.model';
import { formatFechaHora, formatPrecio } from '../../../../shared/utils/formatos';

/**
 * Pantalla de pago del pedido. De momento el pago es simulado: al pulsar "Pagar" el servidor
 * marca el pedido como pagado y emite el billete (booking ticket), que queda en el perfil.
 */
@Component({
  selector: 'app-checkout-page',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './checkout-page.html'
})
export class CheckoutPage {
  private readonly api = inject(OrdersApiService);
  private readonly router = inject(Router);
  private readonly pendientes = inject(PedidosPendientesStore);

  readonly formatPrecio = formatPrecio;
  readonly formatFechaHora = formatFechaHora;
  readonly etiquetas = ETIQUETAS_PEDIDO;
  readonly clases = CLASES_ESTADO;

  readonly pedido = signal<Order | null>(null);
  readonly cargando = signal(true);
  readonly error = signal<string | null>(null);
  readonly pagando = signal(false);

  /** Hora actual, actualizada cada segundo para la cuenta atrás. */
  private readonly ahora = signal(Date.now());

  /** Milisegundos que quedan para pagar (null si el pedido no caduca o ya no está pendiente). */
  readonly restanteMs = computed(() => {
    const pedido = this.pedido();
    if (!pedido || pedido.status !== 'pending' || !pedido.expiresAt) return null;
    return Math.max(0, new Date(pedido.expiresAt).getTime() - this.ahora());
  });

  readonly cuentaAtras = computed(() => {
    const ms = this.restanteMs();
    if (ms === null) return null;
    const total = Math.ceil(ms / 1000);
    const minutos = Math.floor(total / 60);
    const segundos = total % 60;
    return `${minutos}:${String(segundos).padStart(2, '0')}`;
  });

  /** Ha llegado a 0 pero el servidor aún no lo ha marcado como caducado. */
  readonly tiempoAgotado = computed(() => this.restanteMs() === 0);

  /** Una clave por pedido: si el usuario reintenta el pago, el servidor no lo repite. */
  private clavePago = nuevaClaveIdempotencia();
  private recargadoAlCaducar = false;

  constructor() {
    const suscripcion = inject(ActivatedRoute).paramMap.subscribe((params) => {
      const id = params.get('id');
      if (id) this.cargar(id);
    });
    const reloj = setInterval(() => {
      this.ahora.set(Date.now());
      // Al agotarse el tiempo se recarga: el servidor caduca el pedido y devuelve las plazas.
      const pedido = this.pedido();
      if (this.tiempoAgotado() && pedido && !this.cargando() && !this.recargadoAlCaducar) {
        this.recargadoAlCaducar = true;
        this.cargar(pedido._id);
      }
    }, 1000);
    inject(DestroyRef).onDestroy(() => {
      suscripcion.unsubscribe();
      clearInterval(reloj);
    });
  }

  plazas(n: number): string {
    return `${n} ${n === 1 ? 'plaza' : 'plazas'}`;
  }

  async pagar(): Promise<void> {
    const pedido = this.pedido();
    if (!pedido || pedido.status !== 'pending' || this.pagando() || this.tiempoAgotado()) return;

    this.pagando.set(true);
    try {
      const respuesta = await firstValueFrom(this.api.pagar(pedido._id, this.clavePago));
      this.pedido.set(respuesta.data);
      this.pendientes.quitar(pedido._id);
      await Swal.fire({
        icon: 'success',
        title: '¡Reserva confirmada!',
        html: `Tu localizador es <strong>${respuesta.data.ticket?.code ?? ''}</strong>.<br>Lo tienes guardado en tu perfil.`,
        confirmButtonText: 'Ver mis reservas',
        confirmButtonColor: '#2d6a4f'
      });
      await this.router.navigate(['/perfil'], { queryParams: { tab: 'reservas' } });
    } catch {
      // El interceptor ya muestra el motivo. Se recarga por si el pedido cambió de estado.
      this.clavePago = nuevaClaveIdempotencia();
      this.cargar(pedido._id);
    } finally {
      this.pagando.set(false);
    }
  }

  private cargar(id: string): void {
    this.cargando.set(true);
    this.error.set(null);
    this.api.miPedido(id).subscribe({
      next: (respuesta) => {
        this.pedido.set(respuesta.data);
        // Si ya no está pendiente (pagado, caducado o cancelado) deja de mostrarse el aviso.
        if (respuesta.data.status !== 'pending') this.pendientes.quitar(respuesta.data._id);
        this.cargando.set(false);
      },
      error: () => {
        this.error.set('No se ha podido cargar el pedido.');
        this.cargando.set(false);
      }
    });
  }
}
