import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';
import { CLASES_ESTADO, ETIQUETAS_PEDIDO, EstadoPedido, Order } from '../../../../core/models/order.model';
import { OrdersApiService } from '../../../../core/services/orders-api.service';
import { EmptyState } from '../../../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../../../shared/components/error-state/error-state';
import { formatFechaHora, formatPrecio } from '../../../../shared/utils/formatos';

const POR_PAGINA = 20;

// Gestión de pedidos: de momento el admin solo los consulta (estado, importe, pago y billete).
@Component({
  selector: 'app-pedido-list',
  imports: [RouterLink, EmptyState, ErrorState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pedido-list.html'
})
export class PedidoList {
  private readonly api = inject(OrdersApiService);

  readonly formatFechaHora = formatFechaHora;
  readonly formatPrecio = formatPrecio;
  readonly etiquetas = ETIQUETAS_PEDIDO;
  readonly clases = CLASES_ESTADO;
  readonly filtrosEstado: [EstadoPedido | '', string][] = [
    ['', 'Todos'],
    ['pending', 'Pendientes'],
    ['paid', 'Pagados'],
    ['expired', 'Caducados'],
    ['cancelled', 'Cancelados']
  ];

  readonly estado = signal<EstadoPedido | ''>('');
  readonly pagina = signal(1);
  readonly pedidos = signal<Order[]>([]);
  readonly total = signal(0);
  readonly totalPaginas = signal(1);
  readonly cargando = signal(false);
  readonly error = signal<string | null>(null);

  readonly resumen = computed(() => {
    const total = this.total();
    if (!total) return 'Sin pedidos con estos filtros';
    return `${total} ${total === 1 ? 'pedido' : 'pedidos'}`;
  });

  private carga?: Subscription;

  constructor() {
    this.cargar();
    inject(DestroyRef).onDestroy(() => this.carga?.unsubscribe());
  }

  cambiarEstado(estado: EstadoPedido | ''): void {
    this.estado.set(estado);
    this.irAPagina(1);
  }

  irAPagina(pagina: number): void {
    this.pagina.set(Math.max(1, pagina));
    this.cargar();
  }

  cargar(): void {
    this.carga?.unsubscribe();
    this.cargando.set(true);
    this.error.set(null);
    this.carga = this.api
      .listarPedidosAdmin({ page: this.pagina(), limit: POR_PAGINA, status: this.estado() })
      .subscribe({
        next: (respuesta) => {
          this.pedidos.set(respuesta.data);
          this.total.set(respuesta.total);
          this.totalPaginas.set(respuesta.totalPages);
          this.pagina.set(respuesta.page);
          this.cargando.set(false);
        },
        error: () => {
          this.error.set('No se han podido cargar los pedidos.');
          this.cargando.set(false);
        }
      });
  }

  rutas(pedido: Order): string {
    return pedido.items.map((item) => item.ruta.nombre || 'Salida').join(', ');
  }
}
