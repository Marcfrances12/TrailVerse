import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, retry, throwError, timer } from 'rxjs';
import { ApiService } from './api.service';
import { RecursoRespuesta } from '../models/api-response';
import { Cart } from '../models/cart.model';

/** Datos de concurrencia e idempotencia de cada modificación del carrito. */
export interface OpcionesCambio {
  /** Una clave por acción del usuario: si la petición se reintenta, se reutiliza la misma. */
  idempotencyKey: string;
  /** Versión del carrito que conoce el cliente (If-Match). Sin ella no se comprueba. */
  version?: number;
}

const REINTENTOS = 2;
const CODIGOS_REINTENTABLES = ['IDEMPOTENCY_IN_PROGRESS', 'IDEMPOTENCY_RETRY'];

/**
 * Errores en los que no se sabe si el servidor llegó a aplicar el cambio (sin conexión, timeout,
 * pasarela caída) o en los que la petición original sigue en curso. Reintentar es seguro porque
 * la petición repetida lleva la MISMA Idempotency-Key: el servidor no la ejecuta dos veces.
 */
function esTransitorio(error: unknown): boolean {
  const status = (error as { status?: number })?.status;
  if (status === 0 || status === 408 || status === 502 || status === 503 || status === 504) return true;
  const codigo = error instanceof HttpErrorResponse ? (error.error as { codigo?: string })?.codigo : undefined;
  return status === 409 && !!codigo && CODIGOS_REINTENTABLES.includes(codigo);
}

/** Genera una Idempotency-Key nueva (UUID v4). */
export function nuevaClaveIdempotencia(): string {
  return crypto.randomUUID();
}

@Injectable({ providedIn: 'root' })
export class CartApiService {
  private readonly api = inject(ApiService);

  obtener(): Observable<RecursoRespuesta<Cart>> {
    return this.api.get<RecursoRespuesta<Cart>>('/cart');
  }

  anadir(departureId: string, quantity: number, opciones: OpcionesCambio): Observable<RecursoRespuesta<Cart>> {
    return this.conReintentos(
      this.api.post<RecursoRespuesta<Cart>>('/cart/items', { departureId, quantity }, { headers: this.cabeceras(opciones) })
    );
  }

  actualizar(departureId: string, quantity: number, opciones: OpcionesCambio): Observable<RecursoRespuesta<Cart>> {
    return this.conReintentos(
      this.api.patch<RecursoRespuesta<Cart>>(this.item(departureId), { quantity }, { headers: this.cabeceras(opciones) })
    );
  }

  quitar(departureId: string, opciones: OpcionesCambio): Observable<RecursoRespuesta<Cart>> {
    return this.conReintentos(
      this.api.delete<RecursoRespuesta<Cart>>(this.item(departureId), { headers: this.cabeceras(opciones) })
    );
  }

  vaciar(opciones: OpcionesCambio): Observable<RecursoRespuesta<Cart>> {
    return this.conReintentos(this.api.delete<RecursoRespuesta<Cart>>('/cart', { headers: this.cabeceras(opciones) }));
  }

  private cabeceras({ idempotencyKey, version }: OpcionesCambio): HttpHeaders {
    let cabeceras = new HttpHeaders({ 'Idempotency-Key': idempotencyKey });
    if (version !== undefined) cabeceras = cabeceras.set('If-Match', `"${version}"`);
    return cabeceras;
  }

  /** Reintenta la MISMA petición (mismas cabeceras, misma clave) ante errores transitorios. */
  private conReintentos<T>(peticion: Observable<T>): Observable<T> {
    return peticion.pipe(
      retry({
        count: REINTENTOS,
        delay: (error, intento) => (esTransitorio(error) ? timer(400 * intento) : throwError(() => error))
      })
    );
  }

  private item(departureId: string): string {
    return `/cart/items/${encodeURIComponent(departureId)}`;
  }
}
