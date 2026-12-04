import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  viewChild
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import type { StripeCardCvcElement, StripeCardExpiryElement, StripeCardNumberElement } from '@stripe/stripe-js';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import Swal from 'sweetalert2';
import { OrdersApiService } from '../../../../core/services/orders-api.service';
import { PedidosPendientesStore } from '../../../../core/stores/pedidos-pendientes.store';
import { StripeService } from '../../../../core/services/stripe.service';
import { AuthStore } from '../../../../core/stores/auth.store';
import { CLASES_ESTADO, ETIQUETAS_PEDIDO, Order } from '../../../../core/models/order.model';
import { formatFechaHora, formatPrecio } from '../../../../shared/utils/formatos';

type CampoTarjeta = 'numero' | 'caducidad' | 'cvc';

/**
 * Pantalla de pago del pedido con Stripe (tarjeta):
 *   1. POST /payments/:id/intent  → client_secret (el mismo PaymentIntent en cada intento).
 *   2. stripe.confirmCardPayment  → el navegador cobra (con 3D Secure si el banco lo pide).
 *   3. POST /payments/:id/confirm → el servidor lo comprueba en Stripe, marca el pedido como pagado
 *      y emite el billete (booking ticket), que queda en el perfil.
 * El frontend nunca decide el estado: siempre se muestra lo que devuelve el servidor.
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
  private readonly stripeService = inject(StripeService);
  private readonly auth = inject(AuthStore);

  readonly formatPrecio = formatPrecio;
  readonly formatFechaHora = formatFechaHora;
  readonly etiquetas = ETIQUETAS_PEDIDO;
  readonly clases = CLASES_ESTADO;

  readonly pedido = signal<Order | null>(null);
  readonly cargando = signal(true);
  readonly error = signal<string | null>(null);
  readonly pagando = signal(false);

  /** Los pagos con tarjeta son solo para clientes (rol USER). */
  readonly puedePagar = computed(() => this.auth.hasRole('USER'));

  // ── Tarjeta: tres campos de Stripe (número, caducidad y CVC) ──
  private readonly contenedorTarjeta = viewChild<ElementRef<HTMLElement>>('tarjeta');
  /** El campo del número es el que se pasa a confirmCardPayment: Stripe une los tres por dentro. */
  private tarjeta: StripeCardNumberElement | null = null;
  private campos: Array<StripeCardNumberElement | StripeCardExpiryElement | StripeCardCvcElement> = [];
  private montadaEn: HTMLElement | null = null;
  readonly tarjetaLista = signal(false);
  private readonly completos = signal<Record<CampoTarjeta, boolean>>({ numero: false, caducidad: false, cvc: false });
  private readonly erroresCampo = signal<Record<CampoTarjeta, string | null>>({ numero: null, caducidad: null, cvc: null });
  readonly tarjetaCompleta = computed(() => Object.values(this.completos()).every(Boolean));
  /** Error del primer campo que lo tenga (número → caducidad → CVC). */
  readonly errorCampo = computed(() => {
    const errores = this.erroresCampo();
    return errores.numero ?? errores.caducidad ?? errores.cvc;
  });
  readonly errorPago = signal<string | null>(null);
  readonly avisoPago = signal<string | null>(null);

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

  private recargadoAlCaducar = false;
  /** Pedido del que ya se ha intentado recuperar el pago tras una recarga del navegador. */
  private recuperado: string | null = null;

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
    // El hueco de la tarjeta aparece y desaparece con el estado del pedido: se monta cada vez que aparece.
    effect(() => {
      const contenedor = this.contenedorTarjeta()?.nativeElement ?? null;
      if (contenedor && contenedor !== this.montadaEn) void this.montarTarjeta(contenedor);
    });
    inject(DestroyRef).onDestroy(() => {
      suscripcion.unsubscribe();
      clearInterval(reloj);
      this.desmontarCampos();
    });
  }

  plazas(n: number): string {
    return `${n} ${n === 1 ? 'plaza' : 'plazas'}`;
  }

  async pagar(): Promise<void> {
    const pedido = this.pedido();
    if (!pedido || pedido.status !== 'pending' || this.pagando() || this.tiempoAgotado()) return;
    if (!this.tarjeta || !this.tarjetaCompleta()) return;

    this.pagando.set(true);
    this.errorPago.set(null);
    this.avisoPago.set(null);
    try {
      // 1. El mismo PaymentIntent en cada intento (el servidor nunca crea dos para un pedido).
      const intent = (await firstValueFrom(this.api.crearIntentPago(pedido._id))).data;

      // 2. Cobrar en Stripe, salvo que ya se cobrara en un intento anterior.
      if (intent.status !== 'succeeded' && intent.status !== 'processing') {
        const stripe = await this.stripeService.stripe();
        if (!stripe) throw new Error('No se ha podido cargar Stripe');
        const resultado = await stripe.confirmCardPayment(intent.clientSecret, { payment_method: { card: this.tarjeta } });
        const yaCobrado = resultado.error?.payment_intent?.status === 'succeeded';
        if (resultado.error && !yaCobrado) {
          // Tarjeta rechazada, 3D Secure cancelado… No se ha cobrado: se puede reintentar.
          this.errorPago.set(resultado.error.message ?? 'No se ha podido completar el pago.');
          return;
        }
      }

      // 3. El servidor comprueba el cobro en Stripe y confirma la reserva.
      await this.confirmar(pedido._id);
    } catch (error) {
      // El interceptor ya avisa de los errores HTTP. Tras un timeout el servidor puede haber
      // confirmado el pago igualmente: se recarga el pedido para mostrar su estado real.
      if (!(error instanceof HttpErrorResponse)) this.errorPago.set('No se ha podido completar el pago. Inténtalo de nuevo.');
      this.cargar(pedido._id);
    } finally {
      this.pagando.set(false);
    }
  }

  private async confirmar(orderId: string): Promise<void> {
    const respuesta = await firstValueFrom(this.api.confirmarPago(orderId));
    this.pedido.set(respuesta.data);
    if (respuesta.data.status !== 'paid') {
      // Stripe aún está procesando el pago (algunos bancos tardan): no se ha confirmado todavía.
      this.avisoPago.set(respuesta.message ?? 'Tu banco aún está procesando el pago.');
      return;
    }
    await this.reservaConfirmada(respuesta.data);
  }

  private async reservaConfirmada(pedido: Order): Promise<void> {
    this.pendientes.quitar(pedido._id);
    await Swal.fire({
      icon: 'success',
      title: '¡Reserva confirmada!',
      html: `Tu localizador es <strong>${pedido.ticket?.code ?? ''}</strong>.<br>Lo tienes guardado en tu perfil.`,
      confirmButtonText: 'Ver mis reservas',
      confirmButtonColor: '#2d6a4f'
    });
    await this.router.navigate(['/perfil'], { queryParams: { tab: 'reservas' } });
  }

  /**
   * Si el usuario pagó en Stripe pero cerró o recargó la página antes de confirmar, al volver
   * se pregunta al servidor: si Stripe ya cobró, se confirma la reserva sin volver a cobrar.
   */
  private async recuperarPago(pedido: Order): Promise<void> {
    if (this.recuperado === pedido._id || pedido.status !== 'pending' || pedido.payment?.method !== 'stripe') return;
    if (!this.puedePagar()) return;
    this.recuperado = pedido._id;
    this.pagando.set(true);
    try {
      const intent = (await firstValueFrom(this.api.crearIntentPago(pedido._id))).data;
      if (intent.status === 'succeeded' || intent.status === 'processing') await this.confirmar(pedido._id);
    } catch {
      // El interceptor ya avisa; el pedido se queda como esté.
    } finally {
      this.pagando.set(false);
    }
  }

  private async montarTarjeta(contenedor: HTMLElement): Promise<void> {
    this.montadaEn = contenedor;
    this.tarjetaLista.set(false);
    try {
      const stripe = await this.stripeService.stripe();
      if (!stripe || this.montadaEn !== contenedor) return;
      this.desmontarCampos();

      const elements = stripe.elements({ locale: 'es' });
      const style = { base: { fontSize: '16px', color: '#1f2d27', '::placeholder': { color: '#8a9a91' } } };
      const numero = elements.create('cardNumber', { style, showIcon: true, placeholder: '1234 1234 1234 1234' });
      const caducidad = elements.create('cardExpiry', { style, placeholder: 'MM / AA' });
      const cvc = elements.create('cardCvc', { style, placeholder: 'CVC' });

      const montar = (
        campo: StripeCardNumberElement | StripeCardExpiryElement | StripeCardCvcElement,
        nombre: CampoTarjeta
      ) => {
        // Los tres tienen los mismos eventos; se tipa como el de número para no repetir el handler.
        const elemento = campo as StripeCardNumberElement;
        elemento.on('change', (evento) => {
          this.completos.update((c) => ({ ...c, [nombre]: evento.complete }));
          this.erroresCampo.update((e) => ({ ...e, [nombre]: evento.error?.message ?? null }));
          this.errorPago.set(null);
        });
        const hueco = contenedor.querySelector<HTMLElement>(`[data-campo="${nombre}"]`);
        if (hueco) elemento.mount(hueco);
      };
      montar(numero, 'numero');
      montar(caducidad, 'caducidad');
      montar(cvc, 'cvc');
      numero.on('ready', () => this.tarjetaLista.set(true));

      this.tarjeta = numero;
      this.campos = [numero, caducidad, cvc];
    } catch {
      this.errorPago.set('No se ha podido cargar el formulario de pago. Revisa tu conexión y recarga la página.');
    }
  }

  private desmontarCampos(): void {
    for (const campo of this.campos) campo.destroy();
    this.campos = [];
    this.tarjeta = null;
    this.completos.set({ numero: false, caducidad: false, cvc: false });
    this.erroresCampo.set({ numero: null, caducidad: null, cvc: null });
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
        void this.recuperarPago(respuesta.data);
      },
      error: () => {
        this.error.set('No se ha podido cargar el pedido.');
        this.cargando.set(false);
      }
    });
  }
}
