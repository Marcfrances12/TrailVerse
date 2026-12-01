import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import Swal from 'sweetalert2';
import { OrdersApiService } from '../../../../core/services/orders-api.service';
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

  readonly formatPrecio = formatPrecio;
  readonly formatFechaHora = formatFechaHora;
  readonly etiquetas = ETIQUETAS_PEDIDO;
  readonly clases = CLASES_ESTADO;

  readonly pedido = signal<Order | null>(null);
  readonly cargando = signal(true);
  readonly error = signal<string | null>(null);
  readonly pagando = signal(false);

  /** Una clave por pedido: si el usuario reintenta el pago, el servidor no lo repite. */
  private clavePago = nuevaClaveIdempotencia();

  constructor() {
    const suscripcion = inject(ActivatedRoute).paramMap.subscribe((params) => {
      const id = params.get('id');
      if (id) this.cargar(id);
    });
    inject(DestroyRef).onDestroy(() => suscripcion.unsubscribe());
  }

  plazas(n: number): string {
    return `${n} ${n === 1 ? 'plaza' : 'plazas'}`;
  }

  async pagar(): Promise<void> {
    const pedido = this.pedido();
    if (!pedido || pedido.status !== 'pending' || this.pagando()) return;

    this.pagando.set(true);
    try {
      const respuesta = await firstValueFrom(this.api.pagar(pedido._id, this.clavePago));
      this.pedido.set(respuesta.data);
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
        this.cargando.set(false);
      },
      error: () => {
        this.error.set('No se ha podido cargar el pedido.');
        this.cargando.set(false);
      }
    });
  }
}
