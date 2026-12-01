import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';
import { BookingTicketDetalle, CLASES_ESTADO, ETIQUETAS_TICKET, EstadoTicket } from '../../../../core/models/order.model';
import { OrdersApiService } from '../../../../core/services/orders-api.service';
import { EmptyState } from '../../../../shared/components/empty-state/empty-state';
import { ErrorState } from '../../../../shared/components/error-state/error-state';
import { formatFechaHora, formatPrecio } from '../../../../shared/utils/formatos';

const POR_PAGINA = 20;

// Billetes emitidos (booking tickets). Se puede buscar por localizador.
@Component({
  selector: 'app-ticket-list',
  imports: [RouterLink, EmptyState, ErrorState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './ticket-list.html'
})
export class TicketList {
  private readonly api = inject(OrdersApiService);

  readonly formatFechaHora = formatFechaHora;
  readonly formatPrecio = formatPrecio;
  readonly etiquetas = ETIQUETAS_TICKET;
  readonly clases = CLASES_ESTADO;
  readonly filtrosEstado: [EstadoTicket | '', string][] = [
    ['', 'Todos'],
    ['issued', 'Emitidos'],
    ['pending', 'Pendientes']
  ];

  readonly estado = signal<EstadoTicket | ''>('');
  readonly codigo = signal('');
  readonly pagina = signal(1);
  readonly tickets = signal<BookingTicketDetalle[]>([]);
  readonly total = signal(0);
  readonly totalPaginas = signal(1);
  readonly cargando = signal(false);
  readonly error = signal<string | null>(null);

  readonly resumen = computed(() => {
    const total = this.total();
    if (!total) return 'Sin billetes con estos filtros';
    return `${total} ${total === 1 ? 'billete' : 'billetes'}`;
  });

  private carga?: Subscription;
  private temporizador?: ReturnType<typeof setTimeout>;

  constructor() {
    this.cargar();
    inject(DestroyRef).onDestroy(() => {
      this.carga?.unsubscribe();
      clearTimeout(this.temporizador);
    });
  }

  cambiarEstado(estado: EstadoTicket | ''): void {
    this.estado.set(estado);
    this.irAPagina(1);
  }

  buscar(evento: Event): void {
    this.codigo.set((evento.target as HTMLInputElement).value);
    clearTimeout(this.temporizador);
    this.temporizador = setTimeout(() => this.irAPagina(1), 350);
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
      .listarTicketsAdmin({
        page: this.pagina(),
        limit: POR_PAGINA,
        status: this.estado(),
        code: this.codigo().trim() || undefined
      })
      .subscribe({
        next: (respuesta) => {
          this.tickets.set(respuesta.data);
          this.total.set(respuesta.total);
          this.totalPaginas.set(respuesta.totalPages);
          this.pagina.set(respuesta.page);
          this.cargando.set(false);
        },
        error: () => {
          this.error.set('No se han podido cargar los billetes.');
          this.cargando.set(false);
        }
      });
  }

  rutas(ticket: BookingTicketDetalle): string {
    return ticket.items.map((item) => item.ruta.nombre || 'Salida').join(', ');
  }
}
