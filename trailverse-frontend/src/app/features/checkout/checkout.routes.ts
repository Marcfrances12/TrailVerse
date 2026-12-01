import { Routes } from '@angular/router';
import { CheckoutPage } from './pages/checkout-page/checkout-page';

export const CHECKOUT_ROUTES: Routes = [
  { path: ':id', component: CheckoutPage, title: 'Pago de la reserva · TrailVerse' }
];
