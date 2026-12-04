import { HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';
import { RecursoRespuesta } from '../models/api-response';
import {
  BookingTicketDetalle,
  EstadoPedido,
  FiltrosPedidosAdmin,
  FiltrosTicketsAdmin,
  Order,
  Pagina
} from '../models/order.model';

function aParams(filtros: object): HttpParams {
  let params = new HttpParams();
  for (const [clave, valor] of Object.entries(filtros)) {
    if (valor !== undefined && valor !== null && valor !== '') params = params.set(clave, String(valor));
  }
  return params;
}

/** Respuesta de POST /payments/:id/intent. */
export interface PaymentIntentPedido {
  clientSecret: string;
  paymentIntentId: string;
  status: string;
}

/** Checkout, pago (Stripe o simulado), pedidos y billetes. */
@Injectable({ providedIn: 'root' })
export class OrdersApiService {
  private readonly api = inject(ApiService);

  /**
   * Convierte el carrito en un pedido pendiente de pago.
   * La Idempotency-Key evita crear dos pedidos con un doble clic o un reintento;
   * If-Match (versión del carrito) evita pagar un carrito que ha cambiado en otra pestaña.
   */
  checkout(idempotencyKey: string, version?: number): Observable<RecursoRespuesta<Order>> {
    let headers = new HttpHeaders({ 'Idempotency-Key': idempotencyKey });
    if (version !== undefined) headers = headers.set('If-Match', `"${version}"`);
    return this.api.post<RecursoRespuesta<Order>>('/checkout', {}, { headers });
  }

  /** Pago simulado: marca el pedido como pagado y emite el billete. */
  pagar(orderId: string, idempotencyKey: string): Observable<RecursoRespuesta<Order>> {
    const headers = new HttpHeaders({ 'Idempotency-Key': idempotencyKey });
    return this.api.post<RecursoRespuesta<Order>>(`/checkout/orders/${encodeURIComponent(orderId)}/pay`, {}, { headers });
  }

  /** Stripe: crea o reutiliza el PaymentIntent del pedido (uno solo por pedido) y devuelve su client_secret. */
  crearIntentPago(orderId: string): Observable<RecursoRespuesta<PaymentIntentPedido>> {
    return this.api.post<RecursoRespuesta<PaymentIntentPedido>>(`/payments/${encodeURIComponent(orderId)}/intent`, {});
  }

  /**
   * Stripe: el servidor comprueba el cobro en Stripe y confirma el pedido. Idempotente: se puede
   * repetir sin miedo (doble clic, timeout, recarga). Si Stripe aún lo procesa, el pedido sigue pending.
   */
  confirmarPago(orderId: string): Observable<RecursoRespuesta<Order>> {
    return this.api.post<RecursoRespuesta<Order>>(`/payments/${encodeURIComponent(orderId)}/confirm`, {});
  }

  miPedido(orderId: string): Observable<RecursoRespuesta<Order>> {
    return this.api.get<RecursoRespuesta<Order>>(`/orders/me/${encodeURIComponent(orderId)}`);
  }

  /** Mis pedidos; con status solo los de ese estado (p. ej. 'pending' = pendientes de pago). */
  misPedidos(page = 1, limit = 10, status?: EstadoPedido): Observable<Pagina<Order>> {
    return this.api.get<Pagina<Order>>('/orders/me', { params: aParams({ page, limit, status }) });
  }

  misTickets(page = 1, limit = 20): Observable<Pagina<BookingTicketDetalle>> {
    return this.api.get<Pagina<BookingTicketDetalle>>('/orders/me/tickets', { params: aParams({ page, limit }) });
  }

  // ── Admin ──
  listarPedidosAdmin(filtros: FiltrosPedidosAdmin = {}): Observable<Pagina<Order>> {
    return this.api.get<Pagina<Order>>('/admin/orders', { params: aParams(filtros) });
  }

  pedidoAdmin(orderId: string): Observable<RecursoRespuesta<Order>> {
    return this.api.get<RecursoRespuesta<Order>>(`/admin/orders/${encodeURIComponent(orderId)}`);
  }

  listarTicketsAdmin(filtros: FiltrosTicketsAdmin = {}): Observable<Pagina<BookingTicketDetalle>> {
    return this.api.get<Pagina<BookingTicketDetalle>>('/admin/booking-tickets', { params: aParams(filtros) });
  }
}
