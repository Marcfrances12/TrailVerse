import { Routes } from '@angular/router';
import { PedidoList } from './pages/pedido-list/pedido-list';
import { PedidoDetail } from './pages/pedido-detail/pedido-detail';
import { TicketList } from './pages/ticket-list/ticket-list';

export const PEDIDOS_ROUTES: Routes = [
  { path: '', component: PedidoList, title: 'Gestión de pedidos · TrailVerse' },
  { path: ':id', component: PedidoDetail, title: 'Pedido · TrailVerse' }
];

export const TICKETS_ROUTES: Routes = [
  { path: '', component: TicketList, title: 'Booking tickets · TrailVerse' }
];
