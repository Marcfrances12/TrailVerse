import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PedidosPendientesStore } from '../../../core/stores/pedidos-pendientes.store';
import { Order } from '../../../core/models/order.model';
import { formatPrecio } from '../../utils/formatos';

/**
 * Aviso de pedidos pendientes de pago, con cuenta atrás y botón "Completar pago".
 * Permite volver a pagar una reserva aunque se haya salido de la pantalla de pago.
 * Si no hay pendientes no muestra nada.
 */
@Component({
  selector: 'app-pedidos-pendientes',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pedidos-pendientes.html'
})
export class PedidosPendientes {
  readonly store = inject(PedidosPendientesStore);
  readonly formatPrecio = formatPrecio;

  /** Versión compacta para el panel lateral del carrito. */
  readonly compacto = input(false);

  plazas(n: number): string {
    return `${n} ${n === 1 ? 'plaza' : 'plazas'}`;
  }

  rutas(pedido: Order): string {
    return pedido.items.map((item) => item.ruta.nombre).filter(Boolean).join(', ') || 'Tu reserva';
  }
}
