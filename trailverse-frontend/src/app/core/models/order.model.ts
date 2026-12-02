export type EstadoPedido = 'pending' | 'paid' | 'expired' | 'cancelled';
export type EstadoPago = 'pending' | 'paid' | 'expired' | 'cancelled';
export type EstadoTicket = 'pending' | 'issued';

/** Línea del pedido: el precio y los datos de la salida se copian en el momento del checkout. */
export interface OrderItem {
  _id: string;
  departureId: string;
  quantity: number;
  price: number;
  subtotal: number;
  currency: 'EUR';
  salida: {
    startDate: string | null;
    endDate: string | null;
    meetingPoint: string;
  };
  ruta: {
    _id: string | null;
    nombre: string;
    slug: string;
  };
}

export interface Payment {
  _id: string;
  status: EstadoPago;
  amount: number;
  currency: 'EUR';
  method: string;
  paidAt: string | null;
}

export interface BookingTicket {
  _id: string;
  orderId: string;
  /** Localizador que ve el cliente, p. ej. TV-8F3K2A9Q. */
  code: string;
  status: EstadoTicket;
  amount: number;
  currency: 'EUR';
  issuedAt: string | null;
  created_at: string;
}

export interface UsuarioPedido {
  _id: string | null;
  email: string | null;
  nombre: string;
}

export interface Order {
  _id: string;
  status: EstadoPedido;
  amount: number;
  currency: 'EUR';
  totalItems: number;
  created_at: string;
  /** Hasta cuándo se puede pagar; después caduca y se liberan las plazas. */
  expiresAt: string | null;
  paidAt: string | null;
  /** Cuándo caducó o se canceló. */
  closedAt: string | null;
  /** Solo en las respuestas de admin. */
  usuario?: UsuarioPedido;
  items: OrderItem[];
  payment: Payment | null;
  ticket: BookingTicket | null;
}

/** Billete con las líneas de su pedido (lo que se muestra en el perfil y en admin). */
export interface BookingTicketDetalle extends BookingTicket {
  usuario?: UsuarioPedido;
  totalItems: number;
  items: OrderItem[];
}

export interface Pagina<T> {
  ok: boolean;
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface FiltrosPedidosAdmin {
  page?: number;
  limit?: number;
  status?: EstadoPedido | '';
  userId?: string;
}

export interface FiltrosTicketsAdmin {
  page?: number;
  limit?: number;
  status?: EstadoTicket | '';
  code?: string;
}

export const ETIQUETAS_PEDIDO: Record<EstadoPedido, string> = {
  pending: 'Pendiente de pago',
  paid: 'Pagado',
  expired: 'Caducado',
  cancelled: 'Cancelado'
};

export const ETIQUETAS_PAGO: Record<EstadoPago, string> = {
  pending: 'Pendiente',
  paid: 'Pagado',
  expired: 'Caducado',
  cancelled: 'Cancelado'
};

export const ETIQUETAS_TICKET: Record<EstadoTicket, string> = {
  pending: 'Pendiente',
  issued: 'Emitido'
};

export const CLASES_ESTADO: Record<EstadoPedido | EstadoPago | EstadoTicket, string> = {
  pending: 'bg-amber-100 text-amber-800',
  expired: 'bg-crema-200 text-tinta-suave',
  paid: 'bg-bosque-100 text-bosque-800',
  issued: 'bg-bosque-100 text-bosque-800',
  cancelled: 'bg-red-100 text-red-700'
};
