import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { CLASES_ESTADO, ETIQUETAS_PAGO, ETIQUETAS_PEDIDO, ETIQUETAS_TICKET, Order } from '../../../../core/models/order.model';
import { OrdersApiService } from '../../../../core/services/orders-api.service';
import { ErrorState } from '../../../../shared/components/error-state/error-state';
import { formatFechaHora, formatPrecio } from '../../../../shared/utils/formatos';

@Component({
  selector: 'app-pedido-detail',
  imports: [RouterLink, ErrorState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pedido-detail.html'
})
export class PedidoDetail {
  private readonly api = inject(OrdersApiService);

  readonly formatFechaHora = formatFechaHora;
  readonly formatPrecio = formatPrecio;
  readonly etiquetas = ETIQUETAS_PEDIDO;
  readonly etiquetasTicket = ETIQUETAS_TICKET;
  readonly etiquetasPago = ETIQUETAS_PAGO;
  readonly clases = CLASES_ESTADO;

  readonly pedido = signal<Order | null>(null);
  readonly cargando = signal(true);
  readonly error = signal<string | null>(null);
  private id = '';

  constructor() {
    const suscripcion = inject(ActivatedRoute).paramMap.subscribe((params) => {
      this.id = params.get('id') ?? '';
      this.cargar();
    });
    inject(DestroyRef).onDestroy(() => suscripcion.unsubscribe());
  }

  cargar(): void {
    this.cargando.set(true);
    this.error.set(null);
    this.api.pedidoAdmin(this.id).subscribe({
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
