import { Injectable } from '@angular/core';
import { loadStripe, Stripe } from '@stripe/stripe-js';
import { environment } from '@environments/environment';

/**
 * Carga Stripe.js una sola vez (desde js.stripe.com, como exige Stripe) y lo comparte.
 * Solo sirve para que el navegador cobre con la tarjeta: los estados del pedido los decide el backend.
 */
@Injectable({ providedIn: 'root' })
export class StripeService {
  private cargando: Promise<Stripe | null> | null = null;

  stripe(): Promise<Stripe | null> {
    this.cargando ??= loadStripe(environment.STRIPE_PUBLISHABLE_KEY).catch((error) => {
      this.cargando = null; // permite reintentarlo si falló la red
      throw error;
    });
    return this.cargando;
  }
}
